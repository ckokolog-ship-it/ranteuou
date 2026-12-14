-- RV_REPORT.sql -- what the pages show (views):
--   RV_AGENDA        each appointment with its client, resource, service and its files (how many)
--   RV_CLIENT_FILES  the files of the clients, without their content (ready or hidden; not those half-uploaded)
--   RV_DAY           each day of each resource: appointments, minutes booked, those that did not come, cancelled
--   RV_CLIENT_LAST   each client: the last and the next appointment, how many visits, how many files
--   RV_REMIND_DUE    the reminders to send now (rv-api, every few minutes): tomorrow's appointments, booked or
--                    confirmed, of the clients who agreed, by SMS (a phone) and EMAIL (an email), from REMIND_HOUR
--   RV_REMINDERS     the reminders sent or tried, with their appointment and client

create or replace view rv_agenda as
select a.id, a.starts_at, a.ends_at, trunc(a.starts_at) day, a.status, a.note, a.cancel_reason,
       a.client_id, c.last_name, c.first_name, c.phone, c.amka,
       a.resource_id, r.name resource_name, r.kind resource_kind, r.color resource_color,
       a.service_id, s.name service_name, s.color service_color, s.price,
       round((a.ends_at - a.starts_at) * 1440) minutes,
       (select count(*) from rv_file f where f.appt_id = a.id and f.status = 'R') files,
       (select max(p.id) from rv_payment p where p.appt_id = a.id and p.cancelled_at is null) payment_id,
       (select max(p.amount) from rv_payment p where p.appt_id = a.id and p.cancelled_at is null) paid,
       (select max(p.method) from rv_payment p where p.appt_id = a.id and p.cancelled_at is null) paid_method,
       (select listagg(m.channel, ',') within group (order by m.channel) from rv_remind m
         where m.appt_id = a.id and m.status = 'S' and m.starts_at = a.starts_at) reminded,
       a.created_at, a.created_by, a.changed_at, a.changed_by
from rv_appt a
join rv_client c on c.id = a.client_id
join rv_resource r on r.id = a.resource_id
join rv_service s on s.id = a.service_id;

create or replace view rv_client_files as
select f.id, f.client_id, f.appt_id, f.kind, f.file_name, f.mime, f.bytes, f.sha256, f.taken_on, f.note,
       f.status, f.hide_reason, f.created_at, f.created_by, a.starts_at appt_at,
       case when f.thumb is not null then 'Y' else 'N' end has_thumb,
       (select count(*) from rv_comment m where m.file_id = f.id and m.dropped_at is null) comments
from rv_file f
left join rv_appt a on a.id = f.appt_id
where f.status in ('R', 'H');

create or replace view rv_day as
select trunc(a.starts_at) day, a.resource_id, r.name resource_name,
       count(case when a.status not in ('X', 'N') then 1 end) appts,
       nvl(round(sum(case when a.status not in ('X', 'N') then (a.ends_at - a.starts_at) * 1440 end)), 0) minutes,
       count(case when a.status = 'N' then 1 end) missed,
       count(case when a.status = 'X' then 1 end) cancelled
from rv_appt a
join rv_resource r on r.id = a.resource_id
group by trunc(a.starts_at), a.resource_id, r.name;

-- the medication of each client: A taking it, E ended (its "until" passed), S stopped (its day, why)
create or replace view rv_client_meds as
select m.id, m.client_id, m.appt_id, m.drug, m.dose, m.how, m.start_on, m.end_on, m.note,
       m.stopped_on, m.stop_reason, m.created_at, m.created_by, m.stopped_by, a.starts_at appt_at,
       case when m.stopped_on is not null then 'S' when m.end_on < trunc(sysdate) then 'E' else 'A' end state
from rv_med m
left join rv_appt a on a.id = m.appt_id;

create or replace view rv_client_last as
select c.id client_id, c.last_name, c.first_name, c.phone, c.amka, c.active,
       (select max(a.starts_at) from rv_appt a where a.client_id = c.id and a.status = 'D') last_visit,
       (select min(a.starts_at) from rv_appt a
         where a.client_id = c.id and a.status in ('B', 'C') and a.starts_at >= sysdate) next_appt,
       (select count(*) from rv_appt a where a.client_id = c.id and a.status = 'D') visits,
       (select count(*) from rv_file f where f.client_id = c.id and f.status = 'R') files
from rv_client c;

-- the payments (for the book of income and expenses, its link RV): no client, only what was paid and for what
create or replace view rv_payments as
select p.id, p.appt_id, p.amount, p.method, p.paid_at, trunc(p.paid_at) paid_on, p.paid_by,
       p.cancelled_at, p.cancel_reason, case when p.cancelled_at is null then 'P' else 'C' end status,
       a.starts_at, s.name service_name, r.name resource_name
from rv_payment p
join rv_appt a on a.id = p.appt_id
join rv_service s on s.id = a.service_id
join rv_resource r on r.id = a.resource_id;

create or replace view rv_remind_due as
select a.id appt_id, ch.channel, case ch.channel when 'SMS' then c.phone else c.email end sent_to,
       a.starts_at, c.first_name, c.last_name, s.name service_name, r.name resource_name
from rv_appt a
join rv_client c on c.id = a.client_id
join rv_resource r on r.id = a.resource_id
join rv_service s on s.id = a.service_id
cross join (select 'SMS' channel from dual union all select 'EMAIL' from dual) ch
where a.status in ('B', 'C') and c.remind = 'Y' and c.active = 'Y'
  and a.starts_at >= trunc(sysdate) + 1 and a.starts_at < trunc(sysdate) + 2
  and to_number(to_char(sysdate, 'HH24')) >= to_number(rv_core.setting('REMIND_HOUR', '18'))
  and case ch.channel when 'SMS' then c.phone else c.email end is not null
  and not exists (select 1 from rv_remind m
                   where m.appt_id = a.id and m.channel = ch.channel and m.starts_at = a.starts_at
                     and (m.status = 'S' or m.tries >= 3
                          or m.status = 'P' and m.taken_at >= sysdate - 30 / 1440
                          or m.status = 'F' and m.taken_at >= sysdate - 10 / 1440));

create or replace view rv_reminders as
select m.id, m.appt_id, m.channel, m.sent_to, m.starts_at, m.status, m.tries, m.taken_at, m.sent_at, m.error,
       a.client_id, c.last_name, c.first_name, a.status appt_status, r.name resource_name
from rv_remind m
join rv_appt a on a.id = m.appt_id
join rv_client c on c.id = a.client_id
join rv_resource r on r.id = a.resource_id;

-- RV_CORE.sql -- the rules of the appointments, in one place (the package RV_CORE): whoever writes -- the pages,
-- SQL*Plus -- the same rules. Errors RV-1xx (ORA-20101 .. ORA-20199), their words in Greek for the pages.
--
--   clients           add_client, set_client (AMKA: its check digit), set_client_active
--   who and what      set_resource, set_service, add_hours, clear_hours, add_off, drop_off
--   appointments      book (in the hours, not on a day off, no overlap of the resource or of the client: p_force
--                     to book outside the hours), move, set_status (B -> C -> A -> D; N; X with its reason)
--   free times        free_slots (pipelined: select * from table(rv_core.free_slots(:res, :day, :service)))
--   files             new_file (status U, empty content: the REST service writes it in pieces), file_ready (its
--                     length and SHA-256 checked), hide_file (its reason), purge_uploads (those left half-way)
--   medication        add_med (a drug, its dose, how, from .. until), stop_med (the day, why), set_allergies
--   comments          add_comment (on a ready file), drop_comment (by its writer: kept, not shown)
--   who looked        seen (RV_ACCESS: every card and file a user saw, got or added)
--   payments          pay (an appointment arrived or done: once, its price unless said, CASH or CARD), cancel_payment
--                     (its reason); an appointment paid changes only from arrived to done
--   reminders         set_client_remind (the client agreed: Y), remind_take (one rv-api takes a reminder to send:
--                     the other replica gets null), remind_done (sent, or its error); what is due: the view
--                     RV_REMIND_DUE (RV_REPORT.sql)

-- a free time of a resource (free_slots)
create type if not exists rv_slot as object (starts_at date, ends_at date);
/
create type if not exists rv_slots as table of rv_slot;
/

create or replace package rv_core as
  -- the setting (RV_SETTING), or the default
  function setting(p_name varchar2, p_default varchar2 default null) return varchar2;
  procedure set_setting(p_name varchar2, p_value varchar2);

  -- who writes: the user of the page (the REST service sets the client identifier), else of the database
  function who return varchar2;
  -- the day of the week: 1 Monday .. 7 Sunday, whatever the language of the session
  function dow(p_day date) return number;

  -- AMKA: 11 digits, the last the check digit (Luhn): Y or N
  function amka_ok(p_amka varchar2) return varchar2;

  function add_client(p_last_name varchar2, p_first_name varchar2, p_phone varchar2 default null,
                      p_email varchar2 default null, p_birth_date date default null,
                      p_amka varchar2 default null, p_note varchar2 default null) return number;
  procedure set_client(p_id number, p_last_name varchar2, p_first_name varchar2, p_phone varchar2,
                       p_email varchar2, p_birth_date date, p_amka varchar2, p_note varchar2);
  procedure set_client_active(p_id number, p_active varchar2);
  -- the client agreed to the reminders of the appointments (Y) or not (N) (RV-176: Y or N; RV-107: no client)
  procedure set_client_remind(p_id number, p_remind varchar2);

  -- p_id null: a new one; its id
  function set_resource(p_id number, p_name varchar2, p_kind varchar2 default 'D', p_username varchar2 default null,
                        p_color varchar2 default null, p_active varchar2 default 'Y') return number;
  function set_service(p_id number, p_name varchar2, p_minutes number, p_price number default null,
                       p_color varchar2 default null, p_active varchar2 default 'Y') return number;
  -- hours of a day of the week (1 Monday .. 7 Sunday), in minutes from midnight: not over other hours of that day
  procedure add_hours(p_resource_id number, p_dow number, p_min_from number, p_min_to number);
  procedure clear_hours(p_resource_id number, p_dow number default null);
  -- days off: of a resource, or of all (null)
  function add_off(p_resource_id number, p_day_from date, p_day_to date, p_reason varchar2 default null) return number;
  procedure drop_off(p_id number);

  -- is the resource working all of [from, to): Y or N
  function is_open(p_resource_id number, p_from date, p_to date) return varchar2;

  function book(p_client_id number, p_resource_id number, p_service_id number, p_starts_at date,
                p_note varchar2 default null, p_force varchar2 default 'N') return number;
  procedure move(p_id number, p_starts_at date, p_resource_id number default null, p_force varchar2 default 'N');
  procedure set_status(p_id number, p_status varchar2, p_reason varchar2 default null);
  procedure set_note(p_id number, p_note varchar2);

  -- its payment (RV-170: not arrived or done; RV-171: paid already; RV-172: no amount, or not above 0 -- its service
  -- without a price; RV-173: CASH or CARD); its id. Cancelled (RV-174: none, or cancelled already; its reason)
  function pay(p_appt_id number, p_amount number default null, p_method varchar2 default 'CASH') return number;
  procedure cancel_payment(p_id number, p_reason varchar2);

  -- a reminder of an appointment by SMS or EMAIL to p_to, taken to be sent now: its id; null when another took it, or
  -- it was sent for this time already, or tried 3 times (RV-177: SMS or EMAIL; RV-127: no such appointment). The
  -- caller commits, sends, then remind_done (p_ok Y: sent; N: failed, its error) and commits
  function remind_take(p_appt_id number, p_channel varchar2, p_to varchar2) return number;
  procedure remind_done(p_id number, p_ok varchar2, p_error varchar2 default null);

  -- the free times of a resource in a day for a service (every SLOT_MIN minutes, 15); today: from now on
  function free_slots(p_resource_id number, p_day date, p_service_id number) return rv_slots pipelined;

  function new_file(p_client_id number, p_kind varchar2, p_file_name varchar2, p_mime varchar2,
                    p_appt_id number default null, p_taken_on date default null, p_note varchar2 default null) return number;
  procedure file_ready(p_id number, p_bytes number, p_sha256 varchar2);
  procedure hide_file(p_id number, p_reason varchar2);
  procedure set_file_note(p_id number, p_taken_on date, p_note varchar2);
  -- the uploads left half-way (status U, older than UPLOAD_HOURS, 24): deleted; how many
  function purge_uploads return number;

  -- the medication of a client (RV-160: no client; RV-161: no drug; RV-162: until before from; RV-131: an
  -- appointment of another); stopped (RV-163: none, or stopped already; RV-164: why; RV-162: before it started)
  function add_med(p_client_id number, p_drug varchar2, p_dose varchar2, p_how varchar2, p_start_on date,
                   p_end_on date default null, p_appt_id number default null, p_note varchar2 default null) return number;
  procedure stop_med(p_id number, p_reason varchar2, p_on date default null);
  procedure set_allergies(p_client_id number, p_allergies varchar2);

  -- a comment on a ready file (RV-151: empty or over 2000 characters); put aside by its writer only (RV-152)
  function add_comment(p_file_id number, p_body varchar2) return number;
  procedure drop_comment(p_id number);

  -- a user saw (VIEW), got (GET), added (ADD), hid (HIDE) a card of a client (CLIENT) or a file (FILE)
  procedure seen(p_what varchar2, p_ref_id number, p_action varchar2);
end rv_core;
/

create or replace package body rv_core as

  procedure fail(p_no pls_integer, p_text varchar2) is
  begin
    raise_application_error(-20100 - p_no, 'RV-' || to_char(100 + p_no) || ': ' || p_text);
  end;

  function who return varchar2 is
  begin
    return substr(nvl(sys_context('userenv', 'client_identifier'), user), 1, 60);
  end;

  function setting(p_name varchar2, p_default varchar2 default null) return varchar2 is
    v varchar2(400);
  begin
    select value into v from rv_setting where name = upper(p_name);
    return nvl(v, p_default);
  exception
    when no_data_found then return p_default;
  end;

  procedure set_setting(p_name varchar2, p_value varchar2) is
  begin
    if upper(p_name) in ('SLOT_MIN', 'MAX_FILE_MB', 'UPLOAD_HOURS')
       and (p_value is null or not regexp_like(p_value, '^[1-9][0-9]{0,4}$')) then
      fail(90, upper(p_name) || ': ένας θετικός ακέραιος');
    end if;
    -- the reminders (RV-191)
    if upper(p_name) = 'REMIND_ON' and nvl(p_value, '-') not in ('Y', 'N') then
      fail(91, 'REMIND_ON: Y ή N');
    elsif upper(p_name) = 'REMIND_HOUR' and not regexp_like(nvl(p_value, '-'), '^([0-9]|1[0-9]|2[0-3])$') then
      fail(91, 'REMIND_HOUR: ώρα 0-23');
    elsif upper(p_name) = 'SMTP_PORT' and not regexp_like(nvl(p_value, '-'), '^[1-9][0-9]{0,4}$') then
      fail(91, 'SMTP_PORT: μια θύρα (25, 465, 587)');
    elsif upper(p_name) = 'SMTP_SECURITY' and nvl(p_value, '-') not in ('STARTTLS', 'SSL', 'NONE') then
      fail(91, 'SMTP_SECURITY: STARTTLS, SSL ή NONE');
    elsif upper(p_name) = 'SMS_URL' and p_value is not null and not regexp_like(p_value, '^https?://[^[:space:]]+$') then
      fail(91, 'SMS_URL: http://<η διεύθυνση του κινητού>:8080');
    elsif upper(p_name) in ('SMTP_FROM') and p_value is not null
          and not regexp_like(p_value, '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[^@[:space:]<>]+$') then
      fail(91, 'SMTP_FROM: ένα email');
    elsif upper(p_name) in ('REMIND_CLINIC', 'REMIND_PHONE', 'SMS_USER', 'SMTP_HOST', 'SMTP_USER')
          and regexp_like(p_value, '[' || chr(10) || chr(13) || ']') then
      fail(91, upper(p_name) || ': μία γραμμή');
    end if;
    merge into rv_setting s using (select upper(p_name) name from dual) x on (s.name = x.name)
    when matched then update set s.value = p_value
    when not matched then insert (name, value) values (x.name, p_value);
  end;

  function amka_ok(p_amka varchar2) return varchar2 is
    s pls_integer := 0;
    d pls_integer;
  begin
    if p_amka is null or not regexp_like(p_amka, '^[0-9]{11}$') then
      return 'N';
    end if;
    -- Luhn: from the right, every second digit doubled (minus 9 when over 9)
    for i in 1 .. 11 loop
      d := to_number(substr(p_amka, 12 - i, 1));
      if mod(i, 2) = 0 then
        d := d * 2;
        if d > 9 then
          d := d - 9;
        end if;
      end if;
      s := s + d;
    end loop;
    return case when mod(s, 10) = 0 then 'Y' else 'N' end;
  end;

  procedure check_client(p_last_name varchar2, p_first_name varchar2, p_phone varchar2, p_email varchar2,
                         p_birth_date date, p_amka varchar2) is
  begin
    if trim(p_last_name) is null or trim(p_first_name) is null then
      fail(1, 'ο πελάτης θέλει επώνυμο και όνομα');
    end if;
    if p_amka is not null and amka_ok(p_amka) = 'N' then
      fail(2, 'ο ΑΜΚΑ ' || p_amka || ' δεν είναι σωστός (11 ψηφία, το τελευταίο ψηφίο ελέγχου)');
    end if;
    if p_email is not null and not regexp_like(p_email, '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') then
      fail(4, 'το email ' || p_email || ' δεν είναι σωστό');
    end if;
    if p_phone is not null and not regexp_like(p_phone, '^\+?[0-9 ]{6,19}$') then
      fail(5, 'το τηλέφωνο: ψηφία (και + στην αρχή, κενά)');
    end if;
    if p_birth_date > trunc(sysdate) then
      fail(6, 'η ημερομηνία γέννησης είναι στο μέλλον');
    end if;
  end;

  function add_client(p_last_name varchar2, p_first_name varchar2, p_phone varchar2 default null,
                      p_email varchar2 default null, p_birth_date date default null,
                      p_amka varchar2 default null, p_note varchar2 default null) return number is
    v number;
  begin
    check_client(p_last_name, p_first_name, p_phone, p_email, p_birth_date, p_amka);
    insert into rv_client (last_name, first_name, phone, email, birth_date, amka, note, created_by)
    values (trim(p_last_name), trim(p_first_name), trim(p_phone), lower(trim(p_email)), trunc(p_birth_date),
            p_amka, p_note, who)
    returning id into v;
    return v;
  exception
    when dup_val_on_index then fail(3, 'υπάρχει ήδη πελάτης με ΑΜΚΑ ' || p_amka);
  end;

  procedure set_client(p_id number, p_last_name varchar2, p_first_name varchar2, p_phone varchar2,
                       p_email varchar2, p_birth_date date, p_amka varchar2, p_note varchar2) is
  begin
    check_client(p_last_name, p_first_name, p_phone, p_email, p_birth_date, p_amka);
    update rv_client set last_name = trim(p_last_name), first_name = trim(p_first_name), phone = trim(p_phone),
           email = lower(trim(p_email)), birth_date = trunc(p_birth_date), amka = p_amka, note = p_note,
           changed_at = sysdate, changed_by = who
     where id = p_id;
    if sql%rowcount = 0 then
      fail(7, 'δεν υπάρχει πελάτης ' || p_id);
    end if;
  exception
    when dup_val_on_index then fail(3, 'υπάρχει ήδη πελάτης με ΑΜΚΑ ' || p_amka);
  end;

  procedure set_client_remind(p_id number, p_remind varchar2) is
  begin
    if nvl(p_remind, '-') not in ('Y', 'N') then
      fail(76, 'οι υπενθυμίσεις: Y ή N');
    end if;
    update rv_client set remind = p_remind, changed_at = sysdate, changed_by = who where id = p_id;
    if sql%rowcount = 0 then
      fail(7, 'δεν υπάρχει πελάτης ' || p_id);
    end if;
  end;

  procedure set_client_active(p_id number, p_active varchar2) is
  begin
    if p_active is null or p_active not in ('Y', 'N') then
      fail(8, 'ενεργός: Y ή N');
    end if;
    update rv_client set active = p_active, changed_at = sysdate, changed_by = who where id = p_id;
    if sql%rowcount = 0 then
      fail(7, 'δεν υπάρχει πελάτης ' || p_id);
    end if;
  end;

  function set_resource(p_id number, p_name varchar2, p_kind varchar2 default 'D', p_username varchar2 default null,
                        p_color varchar2 default null, p_active varchar2 default 'Y') return number is
    v number := p_id;
  begin
    if trim(p_name) is null then
      fail(10, 'ο γιατρός, η αίθουσα ή το μηχάνημα θέλει όνομα');
    end if;
    if nvl(p_kind, 'D') not in ('D', 'R', 'M') then
      fail(10, 'το είδος: D γιατρός, R αίθουσα, M μηχάνημα');
    end if;
    if p_color is not null and not regexp_like(lower(p_color), '^#[0-9a-f]{6}$') then
      fail(10, 'το χρώμα: #rrggbb');
    end if;
    if v is null then
      insert into rv_resource (name, kind, username, color, active)
      values (trim(p_name), nvl(p_kind, 'D'), lower(trim(p_username)), nvl(lower(p_color), '#3b82f6'), nvl(p_active, 'Y'))
      returning id into v;
    else
      update rv_resource set name = trim(p_name), kind = nvl(p_kind, 'D'), username = lower(trim(p_username)),
             color = nvl(lower(p_color), color), active = nvl(p_active, 'Y')
       where id = v;
      if sql%rowcount = 0 then
        fail(11, 'δεν υπάρχει ' || v);
      end if;
    end if;
    return v;
  exception
    when dup_val_on_index then fail(12, 'υπάρχει ήδη: ' || trim(p_name));
  end;

  function set_service(p_id number, p_name varchar2, p_minutes number, p_price number default null,
                       p_color varchar2 default null, p_active varchar2 default 'Y') return number is
    v number := p_id;
  begin
    if trim(p_name) is null or p_minutes is null or p_minutes not between 5 and 600 or p_minutes <> trunc(p_minutes) then
      fail(13, 'η υπηρεσία θέλει όνομα και διάρκεια 5 έως 600 λεπτά');
    end if;
    if p_price < 0 then
      fail(13, 'η τιμή δεν είναι αρνητική');
    end if;
    if p_color is not null and not regexp_like(lower(p_color), '^#[0-9a-f]{6}$') then
      fail(13, 'το χρώμα: #rrggbb');
    end if;
    if v is null then
      insert into rv_service (name, minutes, price, color, active)
      values (trim(p_name), p_minutes, p_price, nvl(lower(p_color), '#10b981'), nvl(p_active, 'Y'))
      returning id into v;
    else
      update rv_service set name = trim(p_name), minutes = p_minutes, price = p_price,
             color = nvl(lower(p_color), color), active = nvl(p_active, 'Y')
       where id = v;
      if sql%rowcount = 0 then
        fail(11, 'δεν υπάρχει υπηρεσία ' || v);
      end if;
    end if;
    return v;
  exception
    when dup_val_on_index then fail(12, 'υπάρχει ήδη: ' || trim(p_name));
  end;

  procedure add_hours(p_resource_id number, p_dow number, p_min_from number, p_min_to number) is
    n number;
  begin
    if p_dow not between 1 and 7 or p_min_from < 0 or p_min_to > 1440 or p_min_from >= p_min_to
       or p_dow is null or p_min_from is null or p_min_to is null then
      fail(14, 'το ωράριο: ημέρα 1 (Δευτέρα) έως 7, από < έως, μέσα στη μέρα');
    end if;
    select count(*) into n from rv_hours
     where resource_id = p_resource_id and dow = p_dow and min_from < p_min_to and min_to > p_min_from;
    if n > 0 then
      fail(15, 'το ωράριο πέφτει πάνω σε άλλο της ίδιας ημέρας');
    end if;
    insert into rv_hours (resource_id, dow, min_from, min_to) values (p_resource_id, p_dow, p_min_from, p_min_to);
  end;

  procedure clear_hours(p_resource_id number, p_dow number default null) is
  begin
    delete from rv_hours where resource_id = p_resource_id and (p_dow is null or dow = p_dow);
  end;

  function add_off(p_resource_id number, p_day_from date, p_day_to date, p_reason varchar2 default null) return number is
    v number;
  begin
    if p_day_from is null or p_day_to is null or trunc(p_day_from) > trunc(p_day_to) then
      fail(16, 'οι μέρες εκτός: από <= έως');
    end if;
    insert into rv_off (resource_id, day_from, day_to, reason)
    values (p_resource_id, trunc(p_day_from), trunc(p_day_to), p_reason)
    returning id into v;
    return v;
  end;

  procedure drop_off(p_id number) is
  begin
    delete from rv_off where id = p_id;
  end;

  function dow(p_day date) return number is
  begin
    return trunc(p_day) - trunc(p_day, 'IW') + 1;
  end;

  function is_open(p_resource_id number, p_from date, p_to date) return varchar2 is
    n number;
    m_from number := round((p_from - trunc(p_from)) * 1440);
    m_to number := round((p_to - trunc(p_from)) * 1440);
  begin
    select count(*) into n from rv_off
     where (resource_id = p_resource_id or resource_id is null) and trunc(p_from) between day_from and day_to;
    if n > 0 then
      return 'N';
    end if;
    select count(*) into n from rv_hours
     where resource_id = p_resource_id and dow = dow(p_from) and min_from <= m_from and min_to >= m_to;
    return case when n > 0 then 'Y' else 'N' end;
  end;

  -- the appointment may be at [from, to) of the resource for the client (p_except: itself, when moved)
  procedure check_time(p_client_id number, p_resource_id number, p_from date, p_to date, p_except number,
                       p_force varchar2) is
    n number;
    a varchar2(1);
  begin
    -- the resource locked: two who book at once wait for each other here
    begin
      select active into a from rv_resource where id = p_resource_id for update;
    exception
      when no_data_found then fail(20, 'δεν υπάρχει ' || p_resource_id);
    end;
    if a <> 'Y' then
      fail(20, 'δεν είναι ενεργός: ' || p_resource_id);
    end if;
    if nvl(p_force, 'N') <> 'Y' then
      if p_from < sysdate - 5 / 1440 then
        fail(25, 'η ώρα πέρασε');
      end if;
      select count(*) into n from rv_off
       where (resource_id = p_resource_id or resource_id is null) and trunc(p_from) between day_from and day_to;
      if n > 0 then
        fail(22, 'η μέρα ' || to_char(p_from, 'dd/mm/yyyy') || ' είναι κλειστή');
      end if;
      if is_open(p_resource_id, p_from, p_to) = 'N' or trunc(p_to - 1 / 86400) <> trunc(p_from) then
        fail(21, 'εκτός ωραρίου: ' || to_char(p_from, 'dd/mm/yyyy hh24:mi') || ' - ' || to_char(p_to, 'hh24:mi'));
      end if;
    end if;
    select count(*) into n from rv_appt
     where resource_id = p_resource_id and status not in ('X', 'N') and id <> nvl(p_except, -1)
       and starts_at < p_to and ends_at > p_from;
    if n > 0 then
      fail(23, 'υπάρχει ήδη ραντεβού εκείνη την ώρα');
    end if;
    select count(*) into n from rv_appt
     where client_id = p_client_id and status not in ('X', 'N') and id <> nvl(p_except, -1)
       and starts_at < p_to and ends_at > p_from;
    if n > 0 then
      fail(24, 'ο πελάτης έχει ήδη ραντεβού εκείνη την ώρα');
    end if;
  end;

  function book(p_client_id number, p_resource_id number, p_service_id number, p_starts_at date,
                p_note varchar2 default null, p_force varchar2 default 'N') return number is
    v_min number;
    v_from date := trunc(p_starts_at, 'MI');
    v number;
    a varchar2(1);
  begin
    if p_starts_at is null then
      fail(26, 'το ραντεβού θέλει ώρα');
    end if;
    begin
      select active into a from rv_client where id = p_client_id;
    exception
      when no_data_found then fail(7, 'δεν υπάρχει πελάτης ' || p_client_id);
    end;
    if a <> 'Y' then
      fail(9, 'ο πελάτης δεν είναι ενεργός');
    end if;
    begin
      select minutes into v_min from rv_service where id = p_service_id and active = 'Y';
    exception
      when no_data_found then fail(11, 'δεν υπάρχει (ενεργή) υπηρεσία ' || p_service_id);
    end;
    check_time(p_client_id, p_resource_id, v_from, v_from + v_min / 1440, null, p_force);
    insert into rv_appt (client_id, resource_id, service_id, starts_at, ends_at, note, created_by)
    values (p_client_id, p_resource_id, p_service_id, v_from, v_from + v_min / 1440, p_note, who)
    returning id into v;
    return v;
  end;

  procedure move(p_id number, p_starts_at date, p_resource_id number default null, p_force varchar2 default 'N') is
    r rv_appt%rowtype;
    v_from date := trunc(p_starts_at, 'MI');
  begin
    begin
      select * into r from rv_appt where id = p_id for update;
    exception
      when no_data_found then fail(27, 'δεν υπάρχει ραντεβού ' || p_id);
    end;
    if r.status not in ('B', 'C') then
      fail(28, 'μόνο ένα ραντεβού που δεν έγινε ακόμα αλλάζει ώρα');
    end if;
    if p_starts_at is null then
      fail(26, 'το ραντεβού θέλει ώρα');
    end if;
    check_time(r.client_id, nvl(p_resource_id, r.resource_id), v_from, v_from + (r.ends_at - r.starts_at), p_id, p_force);
    update rv_appt set starts_at = v_from, ends_at = v_from + (r.ends_at - r.starts_at),
           resource_id = nvl(p_resource_id, r.resource_id), status = 'B', changed_at = sysdate, changed_by = who
     where id = p_id;
  end;

  procedure set_status(p_id number, p_status varchar2, p_reason varchar2 default null) is
    s varchar2(1);
    n number;
    t varchar2(1) := upper(p_status);
  begin
    begin
      select status into s from rv_appt where id = p_id for update;
    exception
      when no_data_found then fail(27, 'δεν υπάρχει ραντεβού ' || p_id);
    end;
    if not (s = 'B' and t = 'C'
            or s in ('B', 'C') and t in ('A', 'N', 'X')
            or s = 'A' and t = 'D'
            or s in ('A', 'N') and t = 'B') then                 -- (back: arrived or missed by mistake)
      fail(28, 'δεν γίνεται από ' || s || ' σε ' || nvl(t, '-'));
    end if;
    if t = 'X' and trim(p_reason) is null then
      fail(29, 'η ακύρωση θέλει αιτία');
    end if;
    select count(*) into n from rv_payment where appt_id = p_id and cancelled_at is null;
    if n > 0 and not (s = 'A' and t = 'D') then
      fail(75, 'το ραντεβού έχει εισπραχθεί: ακύρωσε πρώτα την είσπραξη');
    end if;
    update rv_appt set status = t, cancel_reason = case when t = 'X' then trim(p_reason) end,
           changed_at = sysdate, changed_by = who
     where id = p_id;
  end;

  procedure set_note(p_id number, p_note varchar2) is
  begin
    update rv_appt set note = p_note, changed_at = sysdate, changed_by = who where id = p_id;
    if sql%rowcount = 0 then
      fail(27, 'δεν υπάρχει ραντεβού ' || p_id);
    end if;
  end;

  function free_slots(p_resource_id number, p_day date, p_service_id number) return rv_slots pipelined is
    v_day date := trunc(p_day);
    v_min number;
    v_step number := to_number(setting('SLOT_MIN', '15'));
    t number;
    f date;
    n number;
  begin
    select minutes into v_min from rv_service where id = p_service_id;
    select count(*) into n from rv_off
     where (resource_id = p_resource_id or resource_id is null) and v_day between day_from and day_to;
    if n > 0 then
      return;
    end if;
    for h in (select min_from, min_to from rv_hours where resource_id = p_resource_id and dow = dow(v_day)
              order by min_from) loop
      t := h.min_from;
      while t + v_min <= h.min_to loop
        f := v_day + t / 1440;
        if f >= sysdate then
          select count(*) into n from rv_appt
           where resource_id = p_resource_id and status not in ('X', 'N')
             and starts_at < f + v_min / 1440 and ends_at > f;
          if n = 0 then
            pipe row (rv_slot(f, f + v_min / 1440));
          end if;
        end if;
        t := t + v_step;
      end loop;
    end loop;
    return;
  exception
    when no_data_found then return;
  end;

  function new_file(p_client_id number, p_kind varchar2, p_file_name varchar2, p_mime varchar2,
                    p_appt_id number default null, p_taken_on date default null, p_note varchar2 default null) return number is
    k varchar2(5) := upper(p_kind);
    m varchar2(100) := lower(trim(p_mime));
    n number;
    v number;
  begin
    select count(*) into n from rv_client where id = p_client_id;
    if n = 0 then
      fail(7, 'δεν υπάρχει πελάτης ' || p_client_id);
    end if;
    if p_appt_id is not null then
      select count(*) into n from rv_appt where id = p_appt_id and client_id = p_client_id;
      if n = 0 then
        fail(31, 'το ραντεβού ' || p_appt_id || ' δεν είναι αυτού του πελάτη');
      end if;
    end if;
    if trim(p_file_name) is null or m is null then
      fail(32, 'το αρχείο θέλει όνομα και είδος (MIME)');
    end if;
    -- the kind and its content: an X-ray an image (or DICOM), an ultrasound a video or an image, a PDF a PDF
    if not (k = 'XRAY' and (m like 'image/%' or m = 'application/dicom')
            or k = 'US' and (m like 'video/%' or m like 'image/%' or m = 'application/dicom')
            or k = 'PDF' and m = 'application/pdf'
            or k = 'IMG' and m like 'image/%'
            or k = 'OTHER') then
      fail(32, 'το αρχείο ' || p_file_name || ' (' || m || ') δεν είναι ' ||
               case k when 'XRAY' then 'ακτινογραφία (εικόνα)' when 'US' then 'υπέρηχος (βίντεο ή εικόνα)'
                      when 'PDF' then 'PDF' when 'IMG' then 'εικόνα' else 'XRAY, US, PDF, IMG ή OTHER' end);
    end if;
    if p_taken_on > trunc(sysdate) then
      fail(36, 'η ημερομηνία της εξέτασης είναι στο μέλλον');
    end if;
    insert into rv_file (client_id, appt_id, kind, file_name, mime, taken_on, note, content, created_by)
    values (p_client_id, p_appt_id, k, substr(trim(p_file_name), 1, 200), m, trunc(p_taken_on), p_note, empty_blob(), who)
    returning id into v;
    return v;
  end;

  procedure file_ready(p_id number, p_bytes number, p_sha256 varchar2) is
    s varchar2(1);
    len number;
  begin
    begin
      select status, dbms_lob.getlength(content) into s, len from rv_file where id = p_id for update;
    exception
      when no_data_found then fail(33, 'δεν υπάρχει αρχείο ' || p_id);
    end;
    if s <> 'U' then
      fail(34, 'το αρχείο ' || p_id || ' δεν ανεβαίνει τώρα');
    end if;
    if p_bytes is null or nvl(len, 0) <> p_bytes or p_bytes = 0 then
      fail(35, 'το αρχείο δεν ανέβηκε ολόκληρο (' || nvl(len, 0) || ' από ' || nvl(p_bytes, 0) || ' bytes)');
    end if;
    if p_bytes > to_number(setting('MAX_FILE_MB', '2048')) * 1048576 then
      fail(37, 'το αρχείο είναι πάνω από ' || setting('MAX_FILE_MB', '2048') || ' MB');
    end if;
    if p_sha256 is null or not regexp_like(lower(p_sha256), '^[0-9a-f]{64}$') then
      fail(35, 'το SHA-256 του αρχείου: 64 δεκαεξαδικά');
    end if;
    update rv_file set status = 'R', bytes = p_bytes, sha256 = lower(p_sha256) where id = p_id;
  end;

  procedure hide_file(p_id number, p_reason varchar2) is
  begin
    if trim(p_reason) is null then
      fail(38, 'η απόκρυψη ενός αρχείου θέλει αιτία');
    end if;
    update rv_file set status = 'H', hide_reason = trim(p_reason), changed_at = sysdate, changed_by = who
     where id = p_id and status = 'R';
    if sql%rowcount = 0 then
      fail(33, 'δεν υπάρχει (έτοιμο) αρχείο ' || p_id);
    end if;
  end;

  procedure set_file_note(p_id number, p_taken_on date, p_note varchar2) is
  begin
    if p_taken_on > trunc(sysdate) then
      fail(36, 'η ημερομηνία της εξέτασης είναι στο μέλλον');
    end if;
    update rv_file set taken_on = trunc(p_taken_on), note = p_note, changed_at = sysdate, changed_by = who
     where id = p_id;
    if sql%rowcount = 0 then
      fail(33, 'δεν υπάρχει αρχείο ' || p_id);
    end if;
  end;

  function purge_uploads return number is
    n number;
  begin
    delete from rv_file
     where status = 'U' and created_at < sysdate - to_number(setting('UPLOAD_HOURS', '24')) / 24;
    n := sql%rowcount;
    return n;
  end;

  function add_med(p_client_id number, p_drug varchar2, p_dose varchar2, p_how varchar2, p_start_on date,
                   p_end_on date default null, p_appt_id number default null, p_note varchar2 default null) return number is
    n number;
    v number;
    s date := trunc(nvl(p_start_on, sysdate));
  begin
    select count(*) into n from rv_client where id = p_client_id;
    if n = 0 then
      fail(60, 'δεν υπάρχει πελάτης ' || p_client_id);
    end if;
    if trim(p_drug) is null then
      fail(61, 'η αγωγή θέλει φάρμακο');
    end if;
    if p_end_on is not null and trunc(p_end_on) < s then
      fail(62, 'το «έως» είναι πριν από το «από»');
    end if;
    if p_appt_id is not null then
      select count(*) into n from rv_appt where id = p_appt_id and client_id = p_client_id;
      if n = 0 then
        fail(31, 'το ραντεβού ' || p_appt_id || ' δεν είναι αυτού του πελάτη');
      end if;
    end if;
    insert into rv_med (client_id, appt_id, drug, dose, how, start_on, end_on, note, created_by)
    values (p_client_id, p_appt_id, substr(trim(p_drug), 1, 200), substr(trim(p_dose), 1, 100),
            substr(trim(p_how), 1, 300), s, trunc(p_end_on), substr(p_note, 1, 1000), who)
    returning id into v;
    return v;
  end;

  procedure stop_med(p_id number, p_reason varchar2, p_on date default null) is
    r rv_med%rowtype;
    d date := trunc(nvl(p_on, sysdate));
  begin
    begin
      select * into r from rv_med where id = p_id for update;
    exception
      when no_data_found then fail(63, 'δεν υπάρχει αγωγή ' || p_id);
    end;
    if r.stopped_on is not null then
      fail(63, 'η αγωγή ' || r.drug || ' έχει ήδη διακοπεί');
    end if;
    if trim(p_reason) is null then
      fail(64, 'η διακοπή μιας αγωγής θέλει λόγο');
    end if;
    if d < r.start_on then
      fail(62, 'η διακοπή είναι πριν από την αρχή της αγωγής');
    end if;
    update rv_med set stopped_on = d, stop_reason = substr(trim(p_reason), 1, 300), stopped_by = who where id = p_id;
  end;

  procedure set_allergies(p_client_id number, p_allergies varchar2) is
  begin
    update rv_client set allergies = substr(trim(p_allergies), 1, 500), changed_at = sysdate, changed_by = who
     where id = p_client_id;
    if sql%rowcount = 0 then
      fail(60, 'δεν υπάρχει πελάτης ' || p_client_id);
    end if;
  end;

  function add_comment(p_file_id number, p_body varchar2) return number is
    n number;
    v number;
  begin
    if trim(p_body) is null or length(trim(p_body)) > 2000 then
      fail(51, 'το σχόλιο: από 1 έως 2000 χαρακτήρες');
    end if;
    select count(*) into n from rv_file where id = p_file_id and status = 'R';
    if n = 0 then
      fail(33, 'δεν υπάρχει (έτοιμο) αρχείο ' || p_file_id);
    end if;
    insert into rv_comment (file_id, body, created_by) values (p_file_id, trim(p_body), who)
    returning id into v;
    return v;
  end;

  procedure drop_comment(p_id number) is
  begin
    update rv_comment set dropped_at = sysdate, dropped_by = who
     where id = p_id and dropped_at is null and created_by = who;
    if sql%rowcount = 0 then
      fail(52, 'το σχόλιο ' || p_id || ' δεν υπάρχει ή δεν είναι δικό σου');
    end if;
  end;

  procedure seen(p_what varchar2, p_ref_id number, p_action varchar2) is
    c number;
  begin
    if upper(p_what) = 'CLIENT' then
      c := p_ref_id;
    elsif upper(p_what) = 'FILE' then
      select max(client_id) into c from rv_file where id = p_ref_id;
    end if;
    if c is null or upper(p_action) not in ('VIEW', 'GET', 'ADD', 'HIDE') then
      fail(39, 'τι είδε: CLIENT ή FILE που υπάρχει· VIEW, GET, ADD ή HIDE');
    end if;
    insert into rv_access (username, what, ref_id, action, client_id)
    values (who, upper(p_what), p_ref_id, upper(p_action), c);
  end;

  function pay(p_appt_id number, p_amount number default null, p_method varchar2 default 'CASH') return number is
    s varchar2(1);
    price number;
    n number;
    m varchar2(40) := upper(substr(trim(nvl(p_method, 'CASH')), 1, 40));
    v number;
  begin
    begin
      select a.status, v.price into s, price from rv_appt a join rv_service v on v.id = a.service_id
       where a.id = p_appt_id for update of a.status;
    exception
      when no_data_found then fail(27, 'δεν υπάρχει ραντεβού ' || p_appt_id);
    end;
    if s not in ('A', 'D') then
      fail(70, 'εισπράττεται μόνο ραντεβού που ήρθε ή ολοκληρώθηκε');
    end if;
    select count(*) into n from rv_payment where appt_id = p_appt_id and cancelled_at is null;
    if n > 0 then
      fail(71, 'το ραντεβού έχει ήδη εισπραχθεί');
    end if;
    if nvl(p_amount, price) is null or nvl(p_amount, price) <= 0 then
      fail(72, 'το ποσό πρέπει να είναι πάνω από 0 (η υπηρεσία δεν έχει τιμή: γράψε το ποσό)');
    end if;
    if m not in ('CASH', 'CARD') then
      fail(73, 'τρόπος πληρωμής: μετρητά (CASH) ή κάρτα (CARD)');
    end if;
    insert into rv_payment (appt_id, amount, method, paid_by)
    values (p_appt_id, round(nvl(p_amount, price), 2), m, who)
    returning id into v;
    return v;
  end;

  procedure cancel_payment(p_id number, p_reason varchar2) is
    c date;
  begin
    begin
      select cancelled_at into c from rv_payment where id = p_id for update;
    exception
      when no_data_found then fail(74, 'δεν υπάρχει είσπραξη ' || p_id);
    end;
    if c is not null then
      fail(74, 'η είσπραξη έχει ήδη ακυρωθεί');
    end if;
    if trim(p_reason) is null then
      fail(74, 'η ακύρωση μιας είσπραξης θέλει αιτία');
    end if;
    update rv_payment set cancelled_at = sysdate, cancelled_by = who, cancel_reason = substr(trim(p_reason), 1, 200)
     where id = p_id;
  end;

  function remind_take(p_appt_id number, p_channel varchar2, p_to varchar2) return number is
    t  date;
    v  number;
  begin
    if nvl(p_channel, '-') not in ('SMS', 'EMAIL') or trim(p_to) is null then
      fail(77, 'η υπενθύμιση: SMS ή EMAIL, και πού');
    end if;
    begin
      select starts_at into t from rv_appt where id = p_appt_id;
    exception
      when no_data_found then fail(27, 'δεν υπάρχει ραντεβού ' || p_appt_id);
    end;
    begin
      insert into rv_remind (appt_id, channel, sent_to, starts_at) values (p_appt_id, p_channel, substr(trim(p_to), 1, 120), t)
      returning id into v;
      return v;
    exception
      when dup_val_on_index then null;          -- (one already: of another time, failed, or taken by the other)
    end;
    -- again: the appointment moved since (a new time: from the start), or failed / left half-way (being sent for
    -- 30 minutes: its rv-api gone) and not 3 times yet. Its row locked: the other replica, after it, finds it taken
    update rv_remind
       set tries = case when starts_at = t then tries + 1 else 1 end, starts_at = t, status = 'P',
           sent_to = substr(trim(p_to), 1, 120), taken_at = sysdate, sent_at = null, error = null
     where appt_id = p_appt_id and channel = p_channel
       and (starts_at <> t
            or tries < 3 and (status = 'F' and taken_at < sysdate - 10 / 1440
                              or status = 'P' and taken_at < sysdate - 30 / 1440))
    returning id into v;
    return v;                                   -- (no row: null)
  end;

  procedure remind_done(p_id number, p_ok varchar2, p_error varchar2 default null) is
  begin
    update rv_remind
       set status = case when p_ok = 'Y' then 'S' else 'F' end,
           sent_at = case when p_ok = 'Y' then sysdate end,
           error = case when p_ok = 'Y' then null else substr(nvl(p_error, '?'), 1, 400) end
     where id = p_id;
  end;
end rv_core;
/

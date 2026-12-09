-- RV_AUTH.sql -- who may use the appointments, and their sessions (the package RV_AUTH).
--
-- The users are those of the bank: the password is asked of the bank (bk-api, /api/auth/login), never kept here.
-- Here only who of them may come in, and what each may do (each role all of the one before it):
--   VIEW    the diary: who comes when (no card of a client)
--   DESK    the reception: the clients (their cards), the appointments (new, moved, cancelled); not their files
--   DOCTOR  and the files of the clients: X-rays, ultrasound videos, PDF of exams (seen, added, hidden)
--   ADMIN   and the doctors, rooms, machines, services, hours, days off, the users
-- A session: a random token given to the page (rv-api makes it); here only its SHA-256, never the token itself.
-- Errors RV-14x.

create table if not exists rv_user (
  username    varchar2(30)   constraint rv_user_pk primary key
                             constraint rv_user_name_ck check (username = lower(username)),
  full_name   varchar2(100),
  role        varchar2(6)    not null constraint rv_user_role_ck check (role in ('VIEW', 'DESK', 'DOCTOR', 'ADMIN')),
  active      varchar2(1)    default 'Y' not null constraint rv_user_active_ck check (active in ('Y', 'N')),
  last_login  date
);

create table if not exists rv_session (
  token_hash  varchar2(64)   constraint rv_session_pk primary key,
  username    varchar2(30)   not null constraint rv_session_user_fk references rv_user,
  client      varchar2(60),
  created_at  date           default sysdate not null,
  expires_at  date           not null
);
create index if not exists rv_session_user_ix on rv_session (username);

-- a ticket to see one file (a video, an image, a PDF in the page: <video src> sends no header of a session): its
-- SHA-256 only, for one file and one user, a few minutes; any replica of rv-api finds it here
create table if not exists rv_ticket (
  token_hash  varchar2(64)   constraint rv_ticket_pk primary key,
  username    varchar2(30)   not null,
  file_id     number         not null,
  expires_at  date           not null
);

create or replace package rv_auth as
  -- hours a session lasts after its last use
  c_hours constant number := 12;

  -- a user of the bank allowed in, with a role (or changed; active N: out, his sessions closed)
  procedure set_user(p_username varchar2, p_full_name varchar2, p_role varchar2, p_active varchar2 default 'Y');

  -- the password was right at the bank: a session for a user of the appointments (RV-140: not one, or not active)
  procedure open_session(p_username varchar2, p_token_hash varchar2, p_client varchar2,
                         o_role out varchar2, o_expires out date);

  -- the user of a session, its life extended (RV-142: none, or expired)
  procedure check_session(p_token_hash varchar2, o_username out varchar2, o_role out varchar2);

  procedure close_session(p_token_hash varchar2);

  -- a ticket for a file (c_ticket_min minutes); who it is for, on its use (RV-145: none, expired, not this file)
  c_ticket_min constant number := 10;
  procedure new_ticket(p_token_hash varchar2, p_username varchar2, p_file_id number);
  function ticket_user(p_token_hash varchar2, p_file_id number) return varchar2;
end rv_auth;
/

create or replace package body rv_auth as

  procedure fail(p_no pls_integer, p_text varchar2) is
  begin
    raise_application_error(-20100 - p_no, 'RV-' || to_char(100 + p_no) || ': ' || p_text);
  end;

  procedure set_user(p_username varchar2, p_full_name varchar2, p_role varchar2, p_active varchar2 default 'Y') is
    v_name varchar2(30) := lower(trim(p_username));
    n number;
  begin
    if v_name is null or not regexp_like(v_name, '^[a-z0-9._-]{1,30}$') then
      fail(43, 'το όνομα χρήστη: γράμματα, ψηφία, . _ -');
    end if;
    if p_role is null or p_role not in ('VIEW', 'DESK', 'DOCTOR', 'ADMIN') then
      fail(44, 'ο ρόλος: VIEW, DESK, DOCTOR ή ADMIN');
    end if;
    merge into rv_user u using (select v_name username from dual) s on (u.username = s.username)
    when matched then update set full_name = p_full_name, role = p_role, active = nvl(p_active, 'Y')
    when not matched then insert (username, full_name, role, active) values (s.username, p_full_name, p_role, nvl(p_active, 'Y'));
    -- always someone who can let others in
    select count(*) into n from rv_user where role = 'ADMIN' and active = 'Y';
    if n = 0 then
      fail(41, 'πρέπει να μείνει τουλάχιστον ένας ενεργός ADMIN');
    end if;
    if nvl(p_active, 'Y') = 'N' then
      delete from rv_session where username = v_name;
    end if;
  end;

  procedure open_session(p_username varchar2, p_token_hash varchar2, p_client varchar2,
                         o_role out varchar2, o_expires out date) is
    v_name varchar2(30) := lower(trim(p_username));
  begin
    begin
      select role into o_role from rv_user where username = v_name and active = 'Y';
    exception
      when no_data_found then
        fail(40, 'ο χρήστης ' || v_name || ' δεν έχει πρόσβαση στα ραντεβού: τον προσθέτει ένας ADMIN');
    end;
    delete from rv_session where expires_at < sysdate;        -- (the old ones, while here)
    o_expires := sysdate + c_hours / 24;
    insert into rv_session (token_hash, username, client, expires_at)
    values (p_token_hash, v_name, substr(p_client, 1, 60), o_expires);
    update rv_user set last_login = sysdate where username = v_name;
  end;

  procedure check_session(p_token_hash varchar2, o_username out varchar2, o_role out varchar2) is
  begin
    select s.username, u.role into o_username, o_role
      from rv_session s join rv_user u on u.username = s.username
     where s.token_hash = p_token_hash and s.expires_at > sysdate and u.active = 'Y';
    update rv_session set expires_at = sysdate + c_hours / 24 where token_hash = p_token_hash;
  exception
    when no_data_found then
      fail(42, 'η σύνδεση έληξε: μπες ξανά');
  end;

  procedure close_session(p_token_hash varchar2) is
  begin
    delete from rv_session where token_hash = p_token_hash;
  end;

  procedure new_ticket(p_token_hash varchar2, p_username varchar2, p_file_id number) is
  begin
    delete from rv_ticket where expires_at < sysdate;          -- (the old ones, while here)
    insert into rv_ticket (token_hash, username, file_id, expires_at)
    values (p_token_hash, lower(p_username), p_file_id, sysdate + c_ticket_min / 1440);
  end;

  function ticket_user(p_token_hash varchar2, p_file_id number) return varchar2 is
    v varchar2(30);
  begin
    select t.username into v from rv_ticket t join rv_user u on u.username = t.username
     where t.token_hash = p_token_hash and t.file_id = p_file_id and t.expires_at > sysdate and u.active = 'Y'
       and u.role in ('DOCTOR', 'ADMIN');
    return v;
  exception
    when no_data_found then
      fail(45, 'το αρχείο δεν ανοίγει: άνοιξέ το ξανά από την καρτέλα');
  end;
end rv_auth;
/

-- CREATE_USER.sql -- the owner of the appointments, once, as SYSTEM, in its pluggable database:
--
--   sqlplus system@FREEPDB1 @CREATE_USER.sql
--
-- It asks for the password of the new user (it is not written in any file of the repo).
-- Then: sqlplus rv@FREEPDB1 @INSTALL.sql demo
set verify off
accept rv_pw char prompt 'Password of the user RV: ' hide
create user rv identified by "&rv_pw"
  default tablespace users quota unlimited on users;
grant create session, create table, create view, create sequence, create procedure,
      create trigger, create type, create synonym to rv;
undefine rv_pw
prompt == user RV: OK
exit

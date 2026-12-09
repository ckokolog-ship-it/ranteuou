-- INSTALL.sql -- the database of the appointments, as its owner (RV), from this folder:
--
--   sqlplus rv/<password>@FREEPDB1 @INSTALL.sql            (the tables, the rules, the settings)
--   sqlplus rv/<password>@FREEPDB1 @INSTALL.sql demo       (and the demo rows: a doctor, clients "(lab)", appointments)
--
-- The files are UTF-8 (Greek): before sqlplus, NLS_LANG=GREEK_GREECE.AL32UTF8 (Linux: export, Windows: set);
-- if not, the check below stops before anything is written. A second run is safe: what exists stays.
-- The user RV: CREATE_USER.sql, as SYSTEM. UNINSTALL.sql removes everything.
set define on
set verify off
set feedback off
set serveroutput on
whenever sqlerror exit failure rollback
alter session set ddl_lock_timeout = 60;
alter session set nls_length_semantics = char;

set termout off
column 1 new_value 1
select '' "1" from dual where rownum = 0;
column demo_file new_value demo_file noprint
select case when lower('&1') = 'demo' then 'RV_DEMO.sql' else 'RV_NODEMO.sql' end demo_file from dual;
set termout on
set define off

prompt == the client reads UTF-8
declare
  w varchar2(20 char) := 'Ωμέγα';
begin
  if length(w) <> 5 then
    raise_application_error(-20001, 'the files are UTF-8: set NLS_LANG=GREEK_GREECE.AL32UTF8 and run again');
  end if;
end;
/
prompt == the tables
@RV_TABLES.sql
prompt == the settings
@RV_BASE.sql
prompt == the packages RV_CORE (the rules), RV_AUTH (the users and their sessions) and the views
@RV_CORE.sql
@RV_AUTH.sql
@RV_REPORT.sql
set define on
prompt == &demo_file
@&demo_file
set define off

prompt == the objects
declare
  n number;
begin
  select count(*) into n from user_objects where status <> 'VALID';
  if n > 0 then
    for o in (select object_type, object_name from user_objects where status <> 'VALID') loop
      dbms_output.put_line('   not valid: ' || o.object_type || ' ' || o.object_name);
    end loop;
    raise_application_error(-20002, n || ' objects not valid (show errors)');
  end if;
end;
/
prompt == RV INSTALL OK
exit

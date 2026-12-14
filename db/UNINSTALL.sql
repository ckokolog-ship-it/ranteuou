-- UNINSTALL.sql -- ALL the appointments removed (the clients and their files too), as its owner RV:
--
--   sqlplus rv/<password>@FREEPDB1 @UNINSTALL.sql
--
-- Not to be undone: a backup first. The user RV stays (drop user rv cascade, as SYSTEM, for it too).
set feedback off
whenever sqlerror continue
drop view rv_reminders;
drop view rv_remind_due;
drop view rv_payments;
drop view rv_client_last;
drop view rv_client_meds;
drop view rv_day;
drop view rv_client_files;
drop view rv_agenda;
drop package rv_core;
drop package rv_auth;
drop table rv_access purge;
drop table rv_comment purge;
drop table rv_med purge;
drop table rv_file purge;
drop table rv_remind purge;
drop table rv_payment purge;
drop table rv_appt purge;
drop table rv_client purge;
drop table rv_off purge;
drop table rv_hours purge;
drop table rv_service purge;
drop table rv_resource purge;
drop table rv_ticket purge;
drop table rv_session purge;
drop table rv_user purge;
drop table rv_setting purge;
drop type rv_slots;
drop type rv_slot;
prompt == RV UNINSTALL OK
exit

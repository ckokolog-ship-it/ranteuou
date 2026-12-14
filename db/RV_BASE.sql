-- RV_BASE.sql -- the settings, once (a second run leaves what was changed):
--   SLOT_MIN      the step of the free times (minutes)
--   MAX_FILE_MB   the largest file (an ultrasound video: some hundreds of MB)
--   UPLOAD_HOURS  after how long an upload left half-way is deleted (rv_core.purge_uploads)
--   REMIND_ON     the reminders of the appointments sent (Y) or not (N: until SMS or email is set up)
--   REMIND_HOUR   from what hour of the day before (18)
--   SMTP_PORT, SMTP_SECURITY   the email (587, STARTTLS); the rest (SMS_URL, SMS_USER, SMTP_HOST, SMTP_USER,
--                 SMTP_FROM, REMIND_CLINIC, REMIND_PHONE, REMIND_TEXT) on the page «Ρυθμίσεις»; the passwords never
--                 here: the Secret rv-remind (RV_SMS_PASSWORD, RV_SMTP_PASSWORD)
merge into rv_setting s
using (select 'SLOT_MIN' name, '15' value from dual
       union all select 'MAX_FILE_MB', '2048' from dual
       union all select 'UPLOAD_HOURS', '24' from dual
       union all select 'REMIND_ON', 'N' from dual
       union all select 'REMIND_HOUR', '18' from dual
       union all select 'SMTP_PORT', '587' from dual
       union all select 'SMTP_SECURITY', 'STARTTLS' from dual) x
on (s.name = x.name)
when not matched then insert (name, value) values (x.name, x.value);
commit;

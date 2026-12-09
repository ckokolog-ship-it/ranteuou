-- RV_BASE.sql -- the settings, once (a second run leaves what was changed):
--   SLOT_MIN      the step of the free times (minutes)
--   MAX_FILE_MB   the largest file (an ultrasound video: some hundreds of MB)
--   UPLOAD_HOURS  after how long an upload left half-way is deleted (rv_core.purge_uploads)
merge into rv_setting s
using (select 'SLOT_MIN' name, '15' value from dual
       union all select 'MAX_FILE_MB', '2048' from dual
       union all select 'UPLOAD_HOURS', '24' from dual) x
on (s.name = x.name)
when not matched then insert (name, value) values (x.name, x.value);
commit;

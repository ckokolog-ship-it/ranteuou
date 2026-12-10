-- RV_DEMO.sql -- demo rows of the lab (INSTALL.sql demo), once (a second run: nothing more): a doctor and a room
-- of ultrasounds, four services, their hours, six clients "(lab)" with made-up AMKA (their check digit right, their
-- numbers no one's), appointments next week, one visit of last week done, and a small PDF of an exam; then
-- RV_DEMO_FILES.sql: X-rays, an ultrasound video, PDF reports, medication and allergies.
-- No real person, no real number.
declare
  n number;
  doc number;
  room number;
  s_exam number;
  s_us number;
  s_xray number;
  s_again number;
  c number;
  a number;
  f number;
  mon date := trunc(sysdate, 'IW') + 7;                     -- the Monday of next week
  pdf varchar2(2000);
  sha varchar2(64);
  b blob;
  type t_names is table of varchar2(200);
  names t_names := t_names(
    'Παπαδόπουλος (lab)|Γιώργος|6900000001|01018000008|1980-01-01',
    'Νικολάου (lab)|Μαρία|6900000002|15058500008|1985-05-15',
    'Γεωργίου (lab)|Ελένη|6900000003|22079000000|1990-07-22',
    'Δημητρίου (lab)|Νίκος|6900000004|03037500000|1975-03-03',
    'Ιωάννου (lab)|Κατερίνα|6900000005|11119200001|1992-11-11',
    'Αθανασίου (lab)|Πέτρος|6900000006|25126500005|1965-12-25');
  ids sys.odcinumberlist := sys.odcinumberlist();
  function part(p_line varchar2, p_no number) return varchar2 is
  begin
    return regexp_substr(p_line, '[^|]+', 1, p_no);
  end;
begin
  select count(*) into n from rv_resource where name = 'Ιατρός Α (lab)';
  if n > 0 then
    dbms_output.put_line('   (the demo is there)');
    return;
  end if;
  doc := rv_core.set_resource(null, 'Ιατρός Α (lab)', 'D', null, '#2563eb');
  room := rv_core.set_resource(null, 'Αίθουσα υπερήχων (lab)', 'R', null, '#9333ea');
  s_exam := rv_core.set_service(null, 'Εξέταση', 20, 40, '#059669');
  s_us := rv_core.set_service(null, 'Υπέρηχος', 30, 60, '#9333ea');
  s_xray := rv_core.set_service(null, 'Ακτινογραφία', 15, 35, '#d97706');
  s_again := rv_core.set_service(null, 'Επανέλεγχος', 10, 0, '#0891b2');
  -- the doctor: Monday to Friday 9:00-14:00, Tuesday and Thursday also 17:00-20:00; the room 9:00-15:00
  for d in 1 .. 5 loop
    rv_core.add_hours(doc, d, 540, 840);
    rv_core.add_hours(room, d, 540, 900);
  end loop;
  rv_core.add_hours(doc, 2, 1020, 1200);
  rv_core.add_hours(doc, 4, 1020, 1200);

  for i in 1 .. names.count loop
    c := rv_core.add_client(part(names(i), 1), part(names(i), 2), part(names(i), 3),
                            null, to_date(part(names(i), 5), 'yyyy-mm-dd'), part(names(i), 4));
    ids.extend;
    ids(ids.count) := c;
  end loop;

  -- next week
  a := rv_core.book(ids(1), doc, s_exam, mon + 9 / 24, null, 'Y');
  a := rv_core.book(ids(2), room, s_us, mon + 10 / 24, 'νηστεία 6 ωρών', 'Y');
  a := rv_core.book(ids(3), doc, s_xray, mon + 1 + 11 / 24, null, 'Y');
  rv_core.set_status(a, 'C');
  a := rv_core.book(ids(4), doc, s_again, mon + 1 + 17.5 / 24, null, 'Y');
  a := rv_core.book(ids(5), room, s_us, mon + 2 + 9.5 / 24, null, 'Y');
  a := rv_core.book(ids(6), doc, s_exam, mon + 3 + 12 / 24, null, 'Y');

  -- last week: a visit done, with the PDF of its exam
  a := rv_core.book(ids(1), doc, s_exam, mon - 14 + 1 + 10 / 24, null, 'Y');
  rv_core.set_status(a, 'A');
  rv_core.set_status(a, 'D');
  pdf := '%PDF-1.4' || chr(10)
      || '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj' || chr(10)
      || '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj' || chr(10)
      || '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj' || chr(10)
      || '4 0 obj<</Length 44>>stream' || chr(10)
      || 'BT /F1 14 Tf 20 60 Td (Lab exam - demo) Tj ET' || chr(10)
      || 'endstream endobj' || chr(10)
      || '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj' || chr(10)
      || 'trailer<</Root 1 0 R>>' || chr(10) || '%%EOF' || chr(10);
  f := rv_core.new_file(ids(1), 'PDF', 'exetaseis-aimatos-lab.pdf', 'application/pdf', a, mon - 13, 'αιματολογικές (demo)');
  select content into b from rv_file where id = f for update;
  dbms_lob.writeappend(b, length(pdf), utl_raw.cast_to_raw(pdf));
  select lower(rawtohex(standard_hash(utl_raw.cast_to_raw(pdf), 'SHA256'))) into sha from dual;
  rv_core.file_ready(f, length(pdf), sha);
  commit;
  dbms_output.put_line('   demo: 2 resources, 4 services, 6 clients, 7 appointments, 1 file');
end;
/

-- the files of the demo (X-rays, an ultrasound video, PDF reports) and its medication: each once, also where the
-- demo rows were there before them
@@RV_DEMO_FILES.sql

#!/usr/bin/env python3
"""demo_files.py -- makes the demo files of the lab and writes them into db/RV_DEMO_FILES.sql (base64, in pieces).

Everything is drawn here, nothing is a real exam: X-rays (a chest, a knee, a hand) drawn with shapes and noise, an
ultrasound "video" of moving speckle, PDF reports with made-up values. Each patient is a demo client "(lab)".
Needs Pillow, numpy and ffmpeg (libx264); run again only to change them:  python3 tools/demo_files.py
"""
import base64
import hashlib
import io
import os
import subprocess
import tempfile
import time

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
rng = np.random.default_rng(7)


def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else FONT, size)


def film(img, blur=6, noise=10):
    """an X-ray look: soft edges, grain, the darker corners"""
    img = img.filter(ImageFilter.GaussianBlur(blur))
    a = np.asarray(img, dtype=np.float32)
    h, w = a.shape
    y, x = np.mgrid[0:h, 0:w]
    vign = 1 - 0.35 * (((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2)
    a = a * vign + rng.normal(0, noise, a.shape)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def label(img, side, text):
    d = ImageDraw.Draw(img)
    d.text((40, 40), side, fill=235, font=font(64, True))
    d.text((40, img.height - 70), text, fill=200, font=font(26))
    return img


def jpeg(img, q=82):
    b = io.BytesIO()
    img.save(b, 'JPEG', quality=q, optimize=True)
    return b.getvalue()


def chest(finding=False):
    w, h = 1000, 1100
    img = Image.new('L', (w, h), 18)
    d = ImageDraw.Draw(img)
    d.ellipse((90, 120, 910, 1080), fill=95)                               # the soft tissue
    d.ellipse((170, 200, 480, 940), fill=40)                               # the lungs (dark)
    d.ellipse((520, 200, 830, 940), fill=40)
    d.ellipse((430, 520, 720, 900), fill=120)                              # the heart
    d.rectangle((470, 60, 530, 1080), fill=170)                            # the spine
    for i in range(10):                                                    # the ribs, both sides
        y = 240 + i * 66
        d.arc((150 - i * 4, y - 40, 520, y + 120), 190, 345, fill=175, width=14)
        d.arc((480, y - 40, 850 + i * 4, y + 120), 195, 350, fill=175, width=14)
    d.line((250, 190, 470, 230), fill=200, width=26)                       # the clavicles
    d.line((530, 230, 750, 190), fill=200, width=26)
    d.ellipse((60, 140, 210, 300), fill=160)                               # the shoulders
    d.ellipse((790, 140, 940, 300), fill=160)
    if finding:                                                            # a shadow low in the right lung (made up)
        d.ellipse((230, 640, 420, 860), fill=88)
        d.ellipse((270, 690, 390, 820), fill=105)
    return label(film(img), 'R', 'ΘΩΡΑΚΑΣ F  ·  (lab) DEMO')


def knee():
    w, h = 800, 1100
    img = Image.new('L', (w, h), 20)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((200, 0, 600, 1100), 120, fill=85)                # the leg
    d.rounded_rectangle((300, 0, 500, 470), 60, fill=185)                 # the femur
    d.ellipse((250, 380, 550, 560), fill=195)                             # its condyles
    d.rounded_rectangle((290, 600, 510, 1100), 50, fill=180)              # the tibia
    d.ellipse((270, 570, 530, 680), fill=190)
    d.rounded_rectangle((520, 640, 570, 1100), 20, fill=150)              # the fibula
    d.ellipse((340, 330, 460, 470), fill=215)                             # the patella
    d.rectangle((250, 560, 550, 585), fill=70)                            # the joint space
    return label(film(img, 5), 'L', 'ΓΟΝΑΤΟ F  ·  (lab) DEMO')


def hand():
    w, h = 900, 1100
    img = Image.new('L', (w, h), 18)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((220, 520, 700, 1100), 140, fill=80)              # the palm and wrist
    fingers = [(260, 230, 0), (360, 120, 0), (460, 90, 0), (560, 140, 0)]
    for x, top, _ in fingers:
        d.rounded_rectangle((x - 45, top, x + 45, 620), 45, fill=80)
        for k, (a, b) in enumerate(((top + 20, top + 140), (top + 160, top + 300), (top + 320, 600))):
            d.rounded_rectangle((x - 20 + k * 2, a, x + 20 - k * 2, b), 16, fill=185)
        d.rounded_rectangle((x - 22, 640, x + 22, 860), 18, fill=175)    # the metacarpals
    d.rounded_rectangle((640, 420, 760, 760), 55, fill=80)                # the thumb
    d.rounded_rectangle((675, 440, 725, 560), 18, fill=185)
    d.rounded_rectangle((670, 580, 730, 760), 18, fill=180)
    for i in range(8):                                                    # the carpals
        d.ellipse((290 + (i % 4) * 75, 880 + (i // 4) * 70, 355 + (i % 4) * 75, 940 + (i // 4) * 70), fill=170)
    d.rounded_rectangle((300, 1020, 430, 1100), 30, fill=180)            # the radius, the ulna
    d.rounded_rectangle((470, 1030, 580, 1100), 30, fill=170)
    return label(film(img, 5), 'R', 'ΑΚΡΑ ΧΕΙΡΑ  ·  (lab) DEMO')


def report(title, rows, note):
    """a PDF of a page: a lab's report, its values made up (A4 at 110 dpi, an image in the PDF)"""
    w, h = 910, 1287
    img = Image.new('L', (w, h), 255)
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, w, 120), fill=235)
    d.text((60, 30), 'Διαγνωστικό εργαστήριο (lab)', fill=0, font=font(34, True))
    d.text((60, 78), 'Οδός Δοκιμής 1 (lab)  ·  ΔΕΙΓΜΑ, ΟΧΙ ΠΡΑΓΜΑΤΙΚΗ ΕΞΕΤΑΣΗ', fill=70, font=font(20))
    d.text((60, 160), title, fill=0, font=font(30, True))
    y = 240
    d.text((60, y), 'Εξέταση', fill=60, font=font(20, True))
    d.text((470, y), 'Τιμή', fill=60, font=font(20, True))
    d.text((640, y), 'Φυσιολογικές', fill=60, font=font(20, True))
    y += 40
    for name, val, ref, bad in rows:
        d.line((60, y - 8, w - 60, y - 8), fill=210)
        d.text((60, y), name, fill=0, font=font(22))
        d.text((470, y), val + (' *' if bad else ''), fill=0, font=font(22, bad))
        d.text((640, y), ref, fill=60, font=font(22))
        y += 44
    y += 30
    for line in note:
        d.text((60, y), line, fill=0, font=font(22))
        y += 34
    d.text((60, h - 90), '* εκτός φυσιολογικών ορίων', fill=60, font=font(18))
    d.text((60, h - 60), 'Όλα τα στοιχεία είναι επινοημένα για το lab.', fill=60, font=font(18))
    b = io.BytesIO()
    day = time.gmtime(1767225600)                                         # (2026-01-01: the same file each run)
    img.save(b, 'PDF', resolution=110, quality=70, creationDate=day, modDate=day)
    return b.getvalue()


def ultrasound():
    """an ultrasound "video": a fan of speckle, an organ breathing in it; H.264, 4 s"""
    w, h, n = 480, 360, 60
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    r = np.hypot(x - w / 2, y + 40)
    ang = np.degrees(np.arctan2(x - w / 2, y + 40))
    fan = (np.abs(ang) < 38) & (r > 60) & (r < 400)
    base = rng.normal(0, 1, (h, w)).astype(np.float32)
    frames = []
    for i in range(n):
        t = i / n * 2 * np.pi
        cx, cy = w / 2 + 30 * np.sin(t), 200 + 12 * np.cos(t)
        organ = ((x - cx) / 110) ** 2 + ((y - cy) / 70) ** 2
        speckle = np.roll(base, i, axis=0) * 0.6 + rng.normal(0, 1, (h, w)) * 0.4
        a = 70 + 30 * speckle
        a = np.where(organ < 1, 28 + 12 * speckle, a)                     # the organ: darker
        a = np.where(np.abs(organ - 1) < 0.08, 210, a)                    # its edge: bright
        a = a * np.clip(1.25 - r / 450, 0.2, 1)                           # deeper: weaker
        a = np.where(fan, a, 0)
        frames.append(np.clip(a, 0, 255).astype(np.uint8))
    img = Image.fromarray(frames[0])
    d = ImageDraw.Draw(img)
    with tempfile.TemporaryDirectory() as tmp:
        for i, f in enumerate(frames):
            im = Image.fromarray(f).convert('RGB')
            d = ImageDraw.Draw(im)
            d.text((10, 10), 'ΥΠΕΡΗΧΟΣ ΚΟΙΛΙΑΣ · (lab) DEMO', fill=(220, 220, 220), font=font(16))
            d.text((10, h - 26), '3.5 MHz  ·  16 cm', fill=(200, 200, 200), font=font(14))
            im.save(f'{tmp}/f{i:03d}.png')
        out = f'{tmp}/us.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-framerate', '15', '-i', f'{tmp}/f%03d.png', '-c:v', 'libx264',
                        '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-crf', '30', '-movflags', '+faststart',
                        '-map_metadata', '-1', '-threads', '1', '-fflags', '+bitexact', out], check=True)
        video = open(out, 'rb').read()
        still = Image.open(f'{tmp}/f020.png').convert('L')
    return video, jpeg(still, 80)


def thumb(data):
    """as rv-api makes it (Thumb.java): at most 320 px, a JPEG"""
    img = Image.open(io.BytesIO(data)).convert('RGB')
    img.thumbnail((320, 320))
    return jpeg(img, 80)


# -- the files: (client AMKA, kind, file name, mime, days ago, note, content, its preview)
def files():
    blood = report('Αιματολογικές – βιοχημικές εξετάσεις', [
        ('Αιμοσφαιρίνη', '14.1 g/dL', '13.5 – 17.5', False), ('Λευκά', '7.200 /μL', '4.000 – 10.500', False),
        ('Αιμοπετάλια', '245.000 /μL', '150.000 – 450.000', False), ('Σάκχαρο', '112 mg/dL', '70 – 100', True),
        ('Χοληστερίνη ολική', '232 mg/dL', '< 200', True), ('HDL', '48 mg/dL', '> 40', False),
        ('LDL', '151 mg/dL', '< 130', True), ('Τριγλυκερίδια', '165 mg/dL', '< 150', True),
        ('Κρεατινίνη', '0.9 mg/dL', '0.7 – 1.3', False), ('SGOT', '24 U/L', '< 40', False),
        ('SGPT', '31 U/L', '< 41', False), ('TSH', '2.1 μIU/mL', '0.4 – 4.0', False)],
        ['Ασθενής: Παπαδόπουλος (lab) Γιώργος', 'Σχόλιο: ήπια υπερχοληστερολαιμία, επανέλεγχος σε 3 μήνες.'])
    blood_old = report('Αιματολογικές – βιοχημικές εξετάσεις', [
        ('Αιμοσφαιρίνη', '13.2 g/dL', '13.5 – 17.5', True), ('Λευκά', '13.900 /μL', '4.000 – 10.500', True),
        ('Αιμοπετάλια', '310.000 /μL', '150.000 – 450.000', False), ('Σάκχαρο', '104 mg/dL', '70 – 100', True),
        ('Χοληστερίνη ολική', '268 mg/dL', '< 200', True), ('HDL', '41 mg/dL', '> 40', False),
        ('LDL', '182 mg/dL', '< 130', True), ('Τριγλυκερίδια', '221 mg/dL', '< 150', True),
        ('Κρεατινίνη', '1.0 mg/dL', '0.7 – 1.3', False), ('CRP', '48 mg/L', '< 5', True),
        ('SGOT', '29 U/L', '< 40', False), ('TSH', '1.8 μIU/mL', '0.4 – 4.0', False)],
        ['Ασθενής: Παπαδόπουλος (lab) Γιώργος', 'Σχόλιο: λευκοκυττάρωση, αυξημένη CRP: λοίμωξη;'])
    xray_report = report('Ακτινολογική έκθεση: γόνατο αριστερό F/P', [],
        ['Ασθενής: Γεωργίου (lab) Ελένη', '',
         'Δεν παρατηρούνται κατάγματα.', 'Ελαφρά στένωση του έσω διαμερίσματος.', 'Μικρά οστεόφυτα στο έσω κόνδυλο.',
         '', 'Συμπέρασμα: αρχόμενη οστεοαρθρίτιδα (δείγμα, όχι πραγματική έκθεση).'])
    video, still = ultrasound()
    c, k, hnd = jpeg(chest()), jpeg(knee()), jpeg(hand())
    c_old = jpeg(chest(True))
    return [
        ('01018000008', 'XRAY', 'thorakas-F-pernysi-lab.jpg', 'image/jpeg', 380, 'θώρακας F, με πυρετό (demo)', c_old, thumb(c_old), False),
        ('01018000008', 'PDF', 'exetaseis-aimatos-pernysi-lab.pdf', 'application/pdf', 381, 'αιματολογικές με πυρετό (demo)', blood_old, None, False),
        ('01018000008', 'XRAY', 'thorakas-F-lab.jpg', 'image/jpeg', 13, 'θώρακας F (demo)', c, thumb(c), True),
        ('01018000008', 'PDF', 'exetaseis-aimatos-2-lab.pdf', 'application/pdf', 13, 'λιπιδαιμικό (demo)', blood, None, True),
        ('15058500008', 'US', 'yperixos-koilias-lab.mp4', 'video/mp4', 20, 'υπέρηχος κοιλίας (demo)', video, None, False),
        ('15058500008', 'US', 'yperixos-koilias-lab.jpg', 'image/jpeg', 20, 'εικόνα από τον υπέρηχο (demo)', still, thumb(still), False),
        ('22079000000', 'XRAY', 'gonato-F-lab.jpg', 'image/jpeg', 40, 'γόνατο αρ. F (demo)', k, thumb(k), False),
        ('22079000000', 'PDF', 'ektheesi-gonatou-lab.pdf', 'application/pdf', 40, 'ακτινολογική έκθεση (demo)', xray_report, None, False),
        ('03037500000', 'XRAY', 'akra-xeira-lab.jpg', 'image/jpeg', 60, 'άκρα χείρα δεξιά (demo)', hnd, thumb(hnd), False),
    ]


def lob(var, column, data, width=1000, per_block=24):
    """the content in pieces: each block appends 24 lines of base64 (a multiple of 4: each decodes alone)"""
    b64 = base64.b64encode(data).decode()
    lines = [b64[i:i + width] for i in range(0, len(b64), width)]
    out = []
    for i in range(0, len(lines), per_block):
        part = "' ||\n    '".join(lines[i:i + per_block])
        out.append(f"""declare
  b blob;
begin
  if :{var} is null then return; end if;
  select {column} into b from rv_file where id = :{var} for update;
  dbms_lob.append(b, utl_encode.base64_decode(utl_raw.cast_to_raw(
    '{part}')));
end;
/""")
    return '\n'.join(out)


def main():
    out = ["""-- RV_DEMO_FILES.sql -- the demo files of the lab (from RV_DEMO.sql: INSTALL.sql demo), once: X-rays, an ultrasound
-- video, PDF reports, all drawn by tools/demo_files.py (nothing real: shapes, noise, made-up values), and some
-- medication and allergies. Made by tools/demo_files.py: do not edit by hand.
variable f number
set feedback off
-- who made them: "demo" (not the owner of the schema)
exec dbms_session.set_identifier('demo')"""]
    total = 0
    for amka, kind, name, mime, ago, note, data, prev, with_appt in files():
        total += len(data)
        sha = hashlib.sha256(data).hexdigest()
        appt = "select max(id) into a from rv_appt where client_id = c and status = 'D';" if with_appt else ''
        out.append(f"""prompt   {name} ({len(data) // 1024} KB)
declare
  c number;
  n number;
  a number;
begin
  :f := null;
  select max(id) into c from rv_client where amka = '{amka}';
  select count(*) into n from rv_file where client_id = c and file_name = '{name}';
  if c is null or n > 0 then return; end if;
  {appt}
  :f := rv_core.new_file(c, '{kind}', '{name}', '{mime}', a, trunc(sysdate) - {ago}, '{note}');
end;
/""")
        out.append(lob('f', 'content', data))
        if prev:
            out.append("begin if :f is not null then update rv_file set thumb = empty_blob() where id = :f; end if; end;\n/")
            out.append(lob('f', 'thumb', prev))
        out.append(f"begin if :f is not null then rv_core.file_ready(:f, {len(data)}, '{sha}'); commit; end if; end;\n/")
    out.append("""prompt   medication and allergies
declare
  c number;
  n number;
  m number;
  fid number;
begin
  select max(id) into c from rv_client where amka = '01018000008';
  select count(*) into n from rv_med where client_id = c;
  if c is null or n > 0 then return; end if;
  rv_core.set_allergies(c, 'Πενικιλίνη (demo)');
  m := rv_core.add_med(c, 'Atorvastatin (demo)', '10 mg', '1 δισκίο το βράδυ', trunc(sysdate) - 13, null,
                       null, 'για τη χοληστερίνη, επανέλεγχος σε 3 μήνες');
  m := rv_core.add_med(c, 'Amoxicillin/Clavulanate (demo)', '875/125 mg', '1 x 2 για 10 ημέρες', trunc(sysdate) - 380,
                       trunc(sysdate) - 371, null, 'για την πνευμονία (πριν μάθουμε την αλλεργία)');
  rv_core.stop_med(m, 'εξάνθημα: αλλεργία στην πενικιλίνη', trunc(sysdate) - 378);
  m := rv_core.add_med(c, 'Paracetamol (demo)', '500 mg', 'έως 3 φορές τη μέρα, όταν πονά', trunc(sysdate) - 40,
                       trunc(sysdate) - 33);
  select max(id) into c from rv_client where amka = '22079000000';
  rv_core.set_allergies(c, 'Ασπιρίνη, ιώδιο (demo)');
  m := rv_core.add_med(c, 'Diclofenac gel (demo)', '1%', 'τοπικά στο γόνατο 2 φορές τη μέρα', trunc(sysdate) - 40, null);
  m := rv_core.add_med(c, 'Ibuprofen (demo)', '400 mg', '1 x 2 μετά το φαγητό', trunc(sysdate) - 40, null);
  rv_core.stop_med(m, 'γαστρικές ενοχλήσεις', trunc(sysdate) - 35);
  -- a comment on an exam
  select max(f.id) into fid from rv_file f where f.file_name = 'thorakas-F-lab.jpg' and f.status = 'R';
  if fid is not null then
    m := rv_core.add_comment(fid, 'Χωρίς ενεργό πνευμονική βλάβη. Καρδιά φυσιολογικού μεγέθους. (demo)');
    m := rv_core.add_comment(fid, 'Σε σύγκριση με την περσινή: η διήθηση δεξιά κάτω υποχώρησε πλήρως. (demo)');
  end if;
  select max(f.id) into fid from rv_file f where f.file_name = 'thorakas-F-pernysi-lab.jpg' and f.status = 'R';
  if fid is not null then
    m := rv_core.add_comment(fid, 'Διήθηση στη δεξιά κάτω πνευμονική ζώνη: πνευμονία; Αντιβίωση, επανέλεγχος. (demo)');
  end if;
  commit;
end;
/
exec dbms_session.clear_identifier
set feedback on""")
    open(os.path.join(ROOT, 'db', 'RV_DEMO_FILES.sql'), 'w').write('\n'.join(out) + '\n')
    print(f'db/RV_DEMO_FILES.sql: {total // 1024} KB of files')


if __name__ == '__main__':
    main()

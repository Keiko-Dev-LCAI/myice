"""Demo AIVM routes.

Accepts a feature id only. Prompts are built here from the fictional sample.
Typed health text is rejected. Nothing in this module reads a visitor payload
into the prompt.
"""

import json
import math
import os
import queue
import re
import tempfile
import threading
import time
from collections import defaultdict
from datetime import datetime, timezone

from flask import Response, jsonify, request

_DIR = os.path.dirname(os.path.abspath(__file__))
_SAMPLE_PATH = os.path.join(_DIR, "demo", "sample-patient.json")
with open(_SAMPLE_PATH, encoding="utf-8") as _f:
    SAMPLE = json.load(_f)

LISTED_FEES = {
    "llama3-8b": 0.02,
    "gemma4:e2b": 0.02,
    "qwen3-vl:8b": 0.02,
    "gpt-oss:20b": 0.04,
    "glm-4.7-flash": 0.02,
    "mistral-small:24b": 0.05,
    "llama3-70b": 0.15,
    "qwen3-vl:30b": 0.08,
    "qwen3.6:27b": 0.06,
    "gemma4:26b": 0.04,
    "gpt-oss:120b": 0.2,
    "qwen3-coder-next": 0.05,
}
DEFAULT_MODEL = "mistral-small:24b"
INTERACTIONS_MODEL = "mistral-small:24b"
COMPARE_MODELS = {
    "mistral-small:24b",
    "gemma4:26b",
    "gemma4:e2b",
    "gpt-oss:20b",
    "llama3-8b",
}
LANGS = {
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "it": "Italian",
    "pt": "Portuguese",
    "zh": "Chinese",
    "ja": "Japanese",
    "ar": "Arabic",
    "hi": "Hindi",
    "th": "Thai",
}

# Terms below are copied from a published medical source. They are not model output.
# es, fr, de, pt, zh, ar: WHO ICD-11 MMS 2026-01 titles for BC81.3, 5A11, BA00,
# 5A00, and foundation entity 558562409 (osteoarthritis), read from id.who.int.
# Penicillin, rash, and severe use those foundation titles. Where the title stayed
# in English, the translated synonym is used: French "Éruption cutanée SAI",
# Portuguese "Erupção cutânea". German penicillin is the word Penizilline inside
# the WHO title "Unerwünschte Nebenwirkungen bei therapeutischer Anwendung: Penizilline".
# ja and hi: MedlinePlus Health Information Translations handouts (atrial fibrillation,
# diabetes, high blood pressure, arthritis, allergies). Japanese penicillin is
# ペニシリン from MHLW (https://www.mhlw.go.jp/web/t_doc?dataId=00ta2958 and
# https://www.mhlw.go.jp/content/11120000/001520763.pdf). Japanese hypothyroidism
# is 甲状腺機能低下症 from https://www.mhlw.go.jp/topics/2006/11/dl/tp1122-1d37.pdf.
# The Hindi atrial-fibrillation handout title is एट्रियल फिब्रिलेशन. That handout
# has no Unicode penicillin or hypothyroidism line, and WHO ICD-11 has no Hindi.
# it: Istituto Superiore di Sanità wording. WHO ICD-11 returned no Italian translation,
# and MedlinePlus Italian has vaccine sheets only.
# th: Mahidol nursing text for atrial fibrillation, and the Thai code list at
# hwd.nmd.go.th for type 2 diabetes. WHO ICD-11 has no Thai for this release.
# Drug names and Appendectomy use the same rule. A term is here only when a
# fetched page showed that spelling. Hindi and Thai have no new terms: no
# national medicines page was fetched, and the Hindi appendectomy handout
# title did not extract as one clean line.
# es: NLM MedlinePlus en español titles. Warfarina a682277-es, Ibuprofeno
# a682159-es, Acetaminofeno a681004-es, Atorvastatina a600045-es, Metformina
# a696005-es, Amlodipina a692044-es, Furosemida a682858-es, Levotiroxina
# a682461-es. Appendectomy is Apendicectomía from
# medlineplus.gov/spanish/ency/article/002921.htm.
# fluid retention (swelling) is retención de líquidos from MedlinePlus
# ácido etacrínico a682857-es: edema (retención de líquidos).
# nightly is por la noche from MedlinePlus simvastatina a692030-es:
# "una vez al día por la noche".
# fr: ANSM Base de données publique des médicaments. warfarine is the stem in
# COUMADINE "warfarine sodique". ibuprofène and paracétamol are on CETAFEN.
# atorvastatine and amlodipine are on CADUET. metformine is on METFORMINE
# ZYDUS. furosémide is on FUROSEMIDE BIOGARAN. lévothyroxine is on LEVOTHYROX.
# Appendectomy is Appendicectomie from the Health Information Translations
# handout linked by MedlinePlus, Appendectomy_FR.pdf.
# fluid retention (swelling) is rétention hydrosodée from the ANSM
# furosémide RCP: "Le furosémide traite toutes les formes de rétention hydrosodée"
# (https://agence-prd.ansm.sante.fr/php/ecodex/rcp/R0430069.htm).
# nightly is le soir from the ANSM simvastatine RCP: "en une prise unique le soir"
# (https://agence-prd.ansm.sante.fr/php/ecodex/rcp/R0445734.htm).
# de: Gelbe Liste Wirkstoff titles Warfarin, Ibuprofen, Paracetamol,
# Atorvastatin, Metformin, Amlodipin, Furosemid, Levothyroxin. Appendectomy is
# Appendektomie, BfArM OPS 2026 code 5-470.
# it: AIFA wording. warfarin and paracetamolo are in AIFA RCP text. ibuprofene,
# metformina, levotiroxina, furosemide, and amlodipina are in the AIFA OsMed
# 2025 appendix. atorvastatina is in AIFA Nota 13. No Italian appendectomy
# page was fetched, so that term is left out.
# pt: INFARMED Prontuário headings Varfarina, Ibuprofeno, Paracetamol,
# Atorvastatina, Metformina, Amlodipina, and Furosemida. levotiroxina is the
# substance named in the INFARMED circular on medicines containing
# levotiroxina; the salt monograph is Levotiroxina sódica. No Portuguese
# appendectomy page was fetched, so that term is left out.
# zh: only Appendectomy, 阑尾切除术, from the MedlinePlus-linked handout
# Appendectomy-CHS.pdf. No Chinese medicines-agency page for these eight names
# was fetched.
# ja: Japanese Pharmacopoeia index published by MHLW. The stem is the spelling
# inside the monograph title: ワルファリンカリウム, イブプロフェン,
# アセトアミノフェン, アトルバスタチンカルシウム, メトホルミン塩酸塩,
# アムロジピンベシル酸塩, フロセミド, レボチロキシンナトリウム.
# Appendectomy is 虫垂切除術, the K718 name in the MHLW fee schedule
# (https://www.mhlw.go.jp/file/06-Seisakujouhou-12400000-Hokenkyoku/0000196297.pdf).
# ar: only Appendectomy, استئصال الزائدة الدودية, from Appendectomy_ARA.pdf.
# No Arabic medicines-agency page for these eight names was fetched.
GLOSSARY = {
    "es": {
        "Atrial fibrillation": "Fibrilación auricular",
        "Type 2 diabetes": "Diabetes mellitus tipo 2",
        "Hypertension": "Hipertensión esencial",
        "Hypothyroidism": "Hipotiroidismo",
        "Osteoarthritis": "Osteoartritis",
        "Penicillin": "Penicilinas",
        "rash": "Erupción cutánea",
        "severe": "Grave",
        "warfarin": "Warfarina",
        "ibuprofen": "Ibuprofeno",
        "acetaminophen": "Acetaminofeno",
        "atorvastatin": "Atorvastatina",
        "metformin": "Metformina",
        "amlodipine": "Amlodipina",
        "furosemide": "Furosemida",
        "levothyroxine": "Levotiroxina",
        "Appendectomy": "Apendicectomía",
        "fluid retention (swelling)": "retención de líquidos",
        "nightly": "por la noche",
    },
    "fr": {
        "Atrial fibrillation": "Fibrillation atriale",
        "Type 2 diabetes": "Diabète sucré de type 2",
        "Hypertension": "Hypertension essentielle",
        "Hypothyroidism": "Hypothyroïdie",
        "Osteoarthritis": "Arthrose",
        "Penicillin": "Pénicillines",
        "rash": "Éruption cutanée",
        "severe": "Sévère",
        "warfarin": "warfarine",
        "ibuprofen": "ibuprofène",
        "acetaminophen": "paracétamol",
        "atorvastatin": "atorvastatine",
        "metformin": "metformine",
        "amlodipine": "amlodipine",
        "furosemide": "furosémide",
        "levothyroxine": "lévothyroxine",
        "Appendectomy": "Appendicectomie",
        "fluid retention (swelling)": "rétention hydrosodée",
        "nightly": "le soir",
    },
    "de": {
        "Atrial fibrillation": "Vorhofflimmern",
        "Type 2 diabetes": "Diabetes mellitus, Typ 2",
        "Hypertension": "Essenzielle Hypertonie",
        "Hypothyroidism": "Hypothyreose",
        "Osteoarthritis": "Arthrose",
        "Penicillin": "Penizilline",
        "rash": "Ausschlag",
        "severe": "Schwergradig",
        "warfarin": "Warfarin",
        "ibuprofen": "Ibuprofen",
        "acetaminophen": "Paracetamol",
        "atorvastatin": "Atorvastatin",
        "metformin": "Metformin",
        "amlodipine": "Amlodipin",
        "furosemide": "Furosemid",
        "levothyroxine": "Levothyroxin",
        "Appendectomy": "Appendektomie",
    },
    "it": {
        "Atrial fibrillation": "fibrillazione atriale",
        "Type 2 diabetes": "diabete mellito di tipo 2",
        "Hypertension": "ipertensione arteriosa",
        "Hypothyroidism": "ipotiroidismo",
        "warfarin": "warfarin",
        "ibuprofen": "ibuprofene",
        "acetaminophen": "paracetamolo",
        "atorvastatin": "atorvastatina",
        "metformin": "metformina",
        "amlodipine": "amlodipina",
        "furosemide": "furosemide",
        "levothyroxine": "levotiroxina",
    },
    "pt": {
        "Atrial fibrillation": "Fibrilação atrial",
        "Type 2 diabetes": "Diabetes mellitus tipo 2",
        "Hypertension": "Hipertensão essencial",
        "Hypothyroidism": "Hipotireoidismo",
        "Osteoarthritis": "Osteoartrite",
        "Penicillin": "Penicilinas",
        "rash": "Erupção cutânea",
        "severe": "Grave",
        "warfarin": "Varfarina",
        "ibuprofen": "Ibuprofeno",
        "acetaminophen": "Paracetamol",
        "atorvastatin": "Atorvastatina",
        "metformin": "Metformina",
        "amlodipine": "Amlodipina",
        "furosemide": "Furosemida",
        "levothyroxine": "levotiroxina",
    },
    "zh": {
        "Atrial fibrillation": "心房颤动",
        "Type 2 diabetes": "2型糖尿病",
        "Hypertension": "原发性高血压",
        "Hypothyroidism": "甲状腺功能减退症",
        "Osteoarthritis": "骨关节炎",
        "Penicillin": "青霉素",
        "rash": "皮疹",
        "severe": "重度",
        "Appendectomy": "阑尾切除术",
    },
    "ja": {
        "Atrial fibrillation": "心房細動",
        "Type 2 diabetes": "2型糖尿病",
        "Hypertension": "高血圧症",
        "Hypothyroidism": "甲状腺機能低下症",
        "Osteoarthritis": "骨関節症",
        "Penicillin": "ペニシリン",
        "rash": "発疹",
        "severe": "重度",
        "warfarin": "ワルファリン",
        "ibuprofen": "イブプロフェン",
        "acetaminophen": "アセトアミノフェン",
        "atorvastatin": "アトルバスタチン",
        "metformin": "メトホルミン",
        "amlodipine": "アムロジピン",
        "furosemide": "フロセミド",
        "levothyroxine": "レボチロキシン",
        "Appendectomy": "虫垂切除術",
    },
    "ar": {
        "Atrial fibrillation": "رجفان أذيني",
        "Type 2 diabetes": "سكري من النمط 2",
        "Hypertension": "ارتفَاع ضَغْط الدَّم الأساسي",
        "Hypothyroidism": "قُصور الدَّرَقِيَّة",
        "Osteoarthritis": "التهاب المفاصل والعظام",
        "Penicillin": "مركبات بِنيسيلين",
        "rash": "طفح",
        "severe": "شديد",
        "Appendectomy": "استئصال الزائدة الدودية",
    },
    "hi": {
        "Atrial fibrillation": "एट्रियल फिब्रिलेशन",
        "Type 2 diabetes": "टाइप 2 डायबिटीज़",
        "Hypertension": "उच्च रक्तचाप",
        "Osteoarthritis": "ऑस्टियोआर्थराइटिस",
        "rash": "चकत्ते",
        "severe": "गंभीर",
    },
    "th": {
        "Atrial fibrillation": "ภาวะหัวใจห้องบนเต้นสั่นพลิ้ว",
        "Type 2 diabetes": "เบาหวานชนิดที่ 2",
    },
}
_ANSWER_ONLY = "Answer only. No reasoning, no headings, no markdown."
# The emergency card does not mention surgery, so this term is doctor-only.
_DOCTOR_ONLY = {"Appendectomy"}


def _terms_for(lang, feature):
    row = GLOSSARY.get(lang or "")
    if not row or feature not in ("translate", "doctor"):
        return None
    if feature == "doctor":
        return row
    return {en: term for en, term in row.items() if en not in _DOCTOR_ONLY}


def _glossary_payload(feature, lang):
    row = _terms_for(lang, feature)
    if not row:
        return None
    return [{"en": en, "term": term} for en, term in row.items()]


def _generic_locks(lang):
    """Brand -> published glossary generic for this language. Doctor checks only."""
    row = GLOSSARY.get(lang or "") or {}
    by_en = {key.casefold(): term for key, term in row.items() if key and term}
    locks = {}
    for med in SAMPLE["medications"]:
        term = by_en.get(str(med.get("generic") or "").casefold())
        if term:
            locks[med["name"]] = term
    return locks


def _with_rules(text, lang=None, feature=None):
    parts = [text]
    row = _terms_for(lang, feature)
    if row:
        bits = "; ".join(f"{en} = {term}" for en, term in row.items())
        parts.append("Use these exact terms: " + bits + ".")
    parts.append(_ANSWER_ONLY)
    return "\n".join(parts)


QUESTIONS = {
    "q1": "What should a first responder know first about this fictional patient? Answer in 4 short sentences.",
    "q2": "Which two medications in this list are a known interaction pair, and what is the pair? Background only.",
    "q3": "List the current medications with dose and how often, in one short paragraph.",
}
DOC_TEXT = {
    "lab": (
        "FICTIONAL LAB REPORT - Alex Demo. This is not a real laboratory result. "
        "Collected 2026-11-02. Panel: CBC. WBC 7.2, RBC 4.6, Hemoglobin 13.8, Platelets 240. "
        "A1C 7.1 percent. INR 2.4. Marked fictional for the MyICE AIVM demo."
    ),
    "rx": (
        "DEMO LABEL - not a real prescription. Patient: Alex Demo (fictional). "
        "Coumadin (warfarin) 5 mg. Take 1 tablet daily. FICTIONAL SAMPLE - do not use."
    ),
}
_ALLOWED = {"feature", "lang", "questionId", "docId", "model"}
_DEMO_CAP = int(os.environ.get("DEMO_JOBS_PER_DAY", "200"))
_CACHE_TTL = 600

_lock = threading.Lock()
_cache = {}
_inflight = {}
_ip_minute = defaultdict(list)
_ip_day = defaultdict(list)
_CAP_PATH = (os.environ.get("MYICE_DEMO_CAP") or "/data/myice-demo-cap.json").strip()
_cap_ok = False
_cap = {"day": "", "jobs": 0, "spendDay": "", "spendJobs": 0, "allowanceDay": ""}


def _utc_day():
    return time.strftime("%Y-%m-%d", time.gmtime())


def _write_locked():
    directory = os.path.dirname(_CAP_PATH) or "."
    tmp = ""
    try:
        fd, tmp = tempfile.mkstemp(prefix=".cap-", suffix=".tmp", dir=directory)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(_cap, fh, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, _CAP_PATH)
        return True
    except Exception:
        if tmp:
            try:
                os.unlink(tmp)
            except Exception:
                pass
        return False


def _load_cap():
    global _cap_ok, _cap
    directory = os.path.dirname(_CAP_PATH) or "."
    if not (os.path.isdir(directory) and os.access(directory, os.W_OK)):
        _cap_ok = False
        print("  [demo] cap store unavailable", flush=True)
        return
    if not os.path.exists(_CAP_PATH):
        today = _utc_day()
        _cap = {"day": today, "jobs": 0, "spendDay": today, "spendJobs": 0, "allowanceDay": ""}
        if _write_locked():
            _cap_ok = True
            print(f"  [demo] cap loaded day={today} jobs=0", flush=True)
        else:
            _cap_ok = False
            print("  [demo] cap store unavailable", flush=True)
        return
    try:
        with open(_CAP_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            raise ValueError("bad cap")
        _cap = {
            "day": str(data.get("day") or ""),
            "jobs": int(data.get("jobs") or 0),
            "spendDay": str(data.get("spendDay") or ""),
            "spendJobs": int(data.get("spendJobs") or 0),
            "allowanceDay": str(data.get("allowanceDay") or ""),
        }
        _cap_ok = True
        print(f"  [demo] cap loaded day={_cap['day']} jobs={_cap['jobs']}", flush=True)
    except Exception:
        _cap_ok = False
        print("  [demo] cap store unavailable", flush=True)


def cap_open():
    return _cap_ok


def spend_room(per_job, cap_lcai):
    global _cap_ok
    if not _cap_ok:
        return False
    today = _utc_day()
    with _lock:
        if _cap["spendDay"] != today:
            _cap["spendDay"] = today
            _cap["spendJobs"] = 0
            if not _write_locked():
                _cap_ok = False
                print("  [demo] cap store unavailable", flush=True)
                return False
        return (int(_cap["spendJobs"]) * float(per_job)) < float(cap_lcai)


def spend_bump():
    global _cap_ok
    if not _cap_ok:
        return
    today = _utc_day()
    with _lock:
        if _cap["spendDay"] != today:
            _cap["spendDay"] = today
            _cap["spendJobs"] = 0
        _cap["spendJobs"] = int(_cap["spendJobs"]) + 1
        if not _write_locked():
            _cap_ok = False
            print("  [demo] cap store unavailable", flush=True)


def allowance_due(today):
    if not _cap_ok:
        return False
    with _lock:
        return str(_cap.get("allowanceDay") or "") != str(today)


def mark_allowance(today):
    global _cap_ok
    if not _cap_ok:
        return False
    with _lock:
        _cap["allowanceDay"] = str(today)
        if not _write_locked():
            _cap_ok = False
            print("  [demo] cap store unavailable", flush=True)
            return False
        return True


_load_cap()


def _client_ip_fallback():
    return request.remote_addr or ""


def _log_fail(feature, prompt, exc):
    detail = re.sub(r"0x[0-9a-fA-F]{6,}", "0x…", str(exc))
    detail = re.sub(r"Bearer\s+\S+", "Bearer …", detail)
    print(
        f"  [demo] failed feature={feature} chars={len(prompt or '')} "
        f"{type(exc).__name__}: {detail[:300]}",
        flush=True,
    )


def _short_addr(addr):
    text = (addr or "").strip()
    if len(text) < 12:
        return text
    return text[:8] + "…" + text[-4:]


def _age_years(dob):
    born = datetime.strptime(dob, "%Y-%m-%d").date()
    today = datetime.now(timezone.utc).date()
    years = today.year - born.year
    if (today.month, today.day) < (born.month, born.day):
        years -= 1
    return years


def _patient_blurb():
    profile = SAMPLE["profile"]
    conditions = ", ".join(item["name"] for item in SAMPLE["conditions"])
    meds = "; ".join(
        f"{item['name']} ({item['generic']}) {item['dose']} {item['freq']} for {item['purpose']}"
        for item in SAMPLE["medications"]
    )
    allergies = ", ".join(
        f"{item['name']} ({item['severity']}, {item['reaction']})" for item in SAMPLE["allergies"]
    )
    alerts = "; ".join(
        item["text"] for item in SAMPLE.get("alerts", []) if item.get("active", True)
    )
    return (
        "FICTIONAL demo patient. Not a real person. Not medical advice.\n"
        f"Name: {profile['name']}. Born: {profile['dob']}. Age: {_age_years(profile['dob'])}. "
        f"Sex: {profile['sex']}. Blood type: {profile['bloodType']}. "
        f"Organ donor: {profile['organDonor']}.\n"
        f"Alerts: {alerts}.\n"
        f"Conditions: {conditions}.\n"
        f"Medications: {meds}.\n"
        f"Allergies: {allergies}.\n"
        f"Emergency contact: {SAMPLE['emergency_contacts'][0]['name']}, "
        f"{SAMPLE['emergency_contacts'][0]['relationship']}.\n"
        f"Code status: {SAMPLE['dnr'].get('status', '')}.\n"
    )


def _doctor_blurb():
    lines = [_patient_blurb(), "Past surgery: Appendectomy, 1998, Demo General.", "Vaccinations: Influenza 2026-10-01; Tdap 2016-04-04."]
    return "\n".join(lines)


def _drop_code_status(text):
    """Remove a line or sentence that starts with 'Code status'. Other lines stay."""
    if not isinstance(text, str) or not text:
        return text
    kept = []
    for line in text.splitlines():
        if re.match(r"\s*code status\b", line, re.IGNORECASE):
            continue
        cleaned = re.sub(
            r"(?:^|(?<=[.!?])\s+)Code status\b[^.!?\n]*[.!?]?",
            "",
            line,
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(r" {2,}", " ", cleaned).rstrip()
        kept.append(cleaned)
    return "\n".join(kept).strip()


def _lock_glossary(text, lang):
    """Swap each English glossary source for its published term. Longest first.
    Whole-word and case-insensitive, so warfarina is left alone. A phrase that
    already starts with its source, such as Hypertension essentielle, is not doubled."""
    row = GLOSSARY.get(lang or "")
    if not isinstance(text, str) or not row:
        return text
    items = sorted(row.items(), key=lambda pair: len(pair[0]), reverse=True)
    for source, term in items:
        if not source or not term:
            continue
        pattern = r"(?<!\w)" + re.escape(source) + r"(?!\w)"
        prefix = re.match(r"^" + re.escape(source), term, re.IGNORECASE)
        if prefix and prefix.end() < len(term):
            pattern += r"(?!" + re.escape(term[prefix.end():]) + r")"
        text = re.compile(pattern, re.IGNORECASE).sub(lambda _match, term=term: term, text)
    return text


def _finish_answer(feature, lang, answer):
    if feature not in ("translate", "doctor") or not isinstance(answer, str):
        return answer
    return _lock_glossary(_drop_code_status(answer), lang)


def _prompt_for(feature, lang, question_id, doc_id):
    language = LANGS.get(lang, "")
    if feature == "ask":
        question = QUESTIONS.get(question_id)
        if not question:
            return None
        return _with_rules(_patient_blurb() + "\nQuestion: " + question)
    if feature == "translate":
        if not language:
            return None
        return _with_rules(
            _drop_code_status(_patient_blurb())
            + f"\nTranslate the emergency card above into {language}. "
            "Keep every medication in the form Brand (generic): the original brand, then the glossary generic inside the parentheses. "
            "Do not replace the brand with the generic. Keep doses and numbers unchanged. "
            "Write every frequency word in full. "
            "Translation only.",
            lang,
            "translate",
        )
    if feature == "brief":
        contact = SAMPLE["emergency_contacts"][0]
        return _with_rules(
            _patient_blurb()
            + f"\nEmergency contact phone: {contact.get('phone', '')}.\n"
            + "Write exactly 3 lines and no other text.\n"
            "Line 1: every alert and every condition.\n"
            "Line 2: every medication with dose, then allergies.\n"
            "Line 3: emergency contact name, relationship, phone, then blood type."
        )
    if feature == "interactions":
        return _with_rules(
            _patient_blurb()
            + "\nBackground only, for a pharmacist to review. "
            "Name the known interaction pair and the risk in one sentence, "
            "for example: X and Y, which raises the risk of ... "
            "No list and no repeats. Do not tell anyone to start or stop a medicine."
        )
    if feature == "document":
        text = DOC_TEXT.get(doc_id)
        if not text:
            return None
        return _with_rules(
            "FICTIONAL sample document. Not a real record.\n"
            + text
            + "\nReply with two lines:\n"
            "CATEGORY: Lab Results or Prescriptions\n"
            "SUMMARY: two sentences. Background only, not medical advice."
        )
    if feature == "compare":
        question = QUESTIONS.get(question_id)
        if not question:
            return None
        return _with_rules(_patient_blurb() + "\nQuestion: " + question)
    if feature == "doctor":
        if not language:
            return None
        brands = ", ".join(item["name"] for item in SAMPLE["medications"])
        return _with_rules(
            _drop_code_status(_doctor_blurb())
            + "\nReply in two parts.\n"
            + "PART 1: one line per brand, exactly `Brand = generic`, with the generic in English "
            + "(example: Coumadin = warfarin). Do not translate PART 1. "
            + f"Brand names in this record: {brands}.\n"
            + f"PART 2: translate the whole patient summary, from the name through the vaccinations, into {language}. "
            + "Keep every medication and the allergy. "
            + "Write each medication as the original brand, the glossary generic in parentheses, then the dose. "
            + "Shape: Brand (glossary generic) 5 mg. "
            + "Do not add a heading that lists the brands. Keep doses and numbers unchanged. "
            + "Write every frequency word in full.\n"
            + "End with this sentence in that language: AI translation: verify doses and names with the original.",
            lang,
            "doctor",
        )
    return None


# Bumps the doctor cache when PART 1 changes. Other features keep their keys.
_DOCTOR_PROMPT_VERSION = "en-generic-1"


def _cache_key(feature, lang, question_id, doc_id, model):
    parts = [feature, lang, question_id, doc_id, model]
    if feature == "doctor":
        parts.append(_DOCTOR_PROMPT_VERSION)
    return "|".join(parts)


def _fresh(entry):
    return entry and (time.time() - entry["ts"]) < _CACHE_TTL


def _public_receipt(raw):
    raw = raw or {}
    model = raw.get("model") or ""
    job = str(raw.get("jobId") or "")
    return {
        "model": model,
        "modelId": raw.get("modelId") or "",
        "worker": _short_addr(raw.get("worker") or ""),
        "sessionId": str(raw.get("sessionId") or ""),
        "jobId": job,
        "feeLCAI": LISTED_FEES.get(model),
        "feeLabel": "listed fee",
        "lightscanUrl": ("https://lightscan.app/ai/jobs/" + job) if job else "",
        "ms": int(raw.get("ms") or 0),
    }


def _demo_count():
    global _cap_ok
    if not _cap_ok:
        return _DEMO_CAP
    today = _utc_day()
    with _lock:
        if _cap["day"] != today:
            _cap["day"] = today
            _cap["jobs"] = 0
            if not _write_locked():
                _cap_ok = False
                print("  [demo] cap store unavailable", flush=True)
                return _DEMO_CAP
        return int(_cap["jobs"])


def _demo_bump():
    global _cap_ok
    if not _cap_ok:
        return
    today = _utc_day()
    with _lock:
        if _cap["day"] != today:
            _cap["day"] = today
            _cap["jobs"] = 0
        _cap["jobs"] = int(_cap["jobs"]) + 1
        if not _write_locked():
            _cap_ok = False
            print("  [demo] cap store unavailable", flush=True)


def _bad_body(data):
    if not isinstance(data, dict):
        return "JSON object required"
    extra = [key for key in data.keys() if key not in _ALLOWED]
    if extra:
        return "This demo does not accept typed text."
    for key, value in data.items():
        if value is None:
            continue
        if not isinstance(value, str):
            return "This demo does not accept typed text."
        if len(value) > 40:
            return "This demo does not accept typed text."
    return ""


def _model_for(feature, requested):
    name = (requested or "").strip()
    if feature == "compare":
        if name not in COMPARE_MODELS:
            return None, "That model is not in this compare."
        return name, ""
    if feature == "interactions" and not name:
        return INTERACTIONS_MODEL, ""
    if name and name not in LISTED_FEES:
        return None, "That model is not in this demo."
    return name or DEFAULT_MODEL, ""


def register(app, gate_ai, ai_done, daily_cap_ok, record_ai_spend, rate_ok, client_ip):
    def _ip():
        try:
            return client_ip() or _client_ip_fallback()
        except Exception:
            return _client_ip_fallback()

    def _payload(feature, lang, question_id, doc_id, model, cached_entry=None):
        if cached_entry:
            body = dict(cached_entry["body"])
            body["cached"] = True
            return body
        return None

    def _remember(key, answer, receipt, glossary=None, generics=None):
        body = {"answer": answer, "receipt": receipt, "cached": False}
        if glossary:
            body["glossary"] = glossary
        if generics:
            body["generics"] = generics
        with _lock:
            _cache[key] = {"ts": time.time(), "body": body}
        return body

    def _spend(receipt):
        fee = receipt.get("feeLCAI") or 0.02
        units = max(1, math.ceil((float(fee) / 0.02) - 1e-9))
        for _ in range(units):
            record_ai_spend()
        _demo_bump()

    def _run_job(prompt, model, on_event):
        if os.environ.get("MYICE_TEST_MODE", "").lower() in ("true", "1", "yes"):
            receipt = _public_receipt({
                "model": model, "modelId": "", "worker": "", "sessionId": "",
                "jobId": "", "ms": 0,
            })
            return "TEST MODE. No LCAI spent.", receipt
        import aivm_client
        text, raw = aivm_client.infer_demo(
            prompt, model_name=model, timeout=180, on_event=on_event,
        )
        receipt = _public_receipt(raw)
        if receipt.get("jobId"):
            _spend(receipt)
            print(
                f"  [demo] model={receipt.get('model')} job={receipt.get('jobId')} "
                f"fee={receipt.get('feeLCAI')}",
                flush=True,
            )
        return text, receipt

    @app.route("/api/demo", methods=["POST"])
    def demo_api():
        data = request.get_json(silent=True) or {}
        why = _bad_body(data)
        if why:
            return jsonify({"error": why}), 400
        feature = (data.get("feature") or "").strip()
        lang = (data.get("lang") or "").strip()
        question_id = (data.get("questionId") or "").strip()
        doc_id = (data.get("docId") or "").strip()
        requested = (data.get("model") or "").strip()
        if feature not in ("ask", "translate", "brief", "interactions", "document", "compare", "doctor"):
            return jsonify({"error": "Unknown demo feature."}), 400
        model, model_err = _model_for(feature, requested)
        if model_err:
            return jsonify({"error": model_err}), 400
        prompt = _prompt_for(feature, lang, question_id, doc_id)
        if not prompt:
            return jsonify({"error": "That demo choice is not available."}), 400
        key = _cache_key(feature, lang, question_id, doc_id, model)
        with _lock:
            hit = _cache.get(key)
        if _fresh(hit):
            body = dict(hit["body"])
            body["cached"] = True
            if request.args.get("stream") == "1":
                return _stream_cached(body)
            return jsonify(body)
        if not _cap_ok:
            return jsonify({"error": "Demo limit store is unavailable"}), 503
        ip = _ip()
        if not rate_ok(_ip_minute, ip, 30, 60):
            return jsonify({"error": "Too many requests from this IP"}), 429

        if _demo_count() >= _DEMO_CAP:
            return jsonify({"error": "Demo limit reached for today"}), 429
        if not daily_cap_ok():
            return jsonify({"error": "Daily AI spend cap reached — try again tomorrow"}), 503
        if not rate_ok(_ip_day, ip + "|day", 30, 86400):
            return jsonify({"error": "Daily AI limit for this network"}), 429

        with _lock:
            waiter = _inflight.get(key)
            if waiter is None:
                done = threading.Event()
                _inflight[key] = done
                owner = True
            else:
                done = waiter
                owner = False
        if not owner:
            done.wait(200)
            with _lock:
                hit = _cache.get(key)
            if _fresh(hit):
                body = dict(hit["body"])
                body["cached"] = True
                if request.args.get("stream") == "1":
                    return _stream_cached(body)
                return jsonify(body)
            return jsonify({"error": "Demo job did not finish. Try again."}), 503

        ok, code, err = gate_ai("")
        if not ok:
            done.set()
            with _lock:
                _inflight.pop(key, None)
            return jsonify(err), code

        if request.args.get("stream") == "1":
            return _stream_job(prompt, model, key, done, feature, lang)

        def _release():
            ai_done()
            done.set()
            with _lock:
                _inflight.pop(key, None)

        try:
            answer, receipt = _run_job(prompt, model, None)
            if not receipt.get("jobId") and not str(answer).startswith("TEST MODE"):
                _release()
                return jsonify({"error": "No worker took that job.", "receipt": receipt}), 503
            answer = _finish_answer(feature, lang, answer)
            generics = _generic_locks(lang) if feature == "doctor" else None
            body = _remember(key, answer, receipt, _glossary_payload(feature, lang), generics)
            _release()
            return jsonify(body)
        except Exception as exc:
            _log_fail(feature, prompt, exc)
            raw = getattr(exc, "demo_receipt", None)
            receipt = _public_receipt(raw) if raw else None
            if receipt and receipt.get("jobId"):
                _spend(receipt)
            message = "No worker is available for that model." if "no worker" in str(exc).lower() or "not listed" in str(exc).lower() else "AI is not available right now."
            payload = {"error": message}
            if receipt and receipt.get("jobId"):
                payload["receipt"] = receipt
            _release()
            return jsonify(payload), 503

    def _stream_cached(body):
        def gen():
            receipt = body.get("receipt") or {}
            stage = {"stage": 7, "name": "receipt", "jobId": receipt.get("jobId") or "", "cached": True}
            yield "event: stage\ndata: " + json.dumps(stage) + "\n\n"
            yield "event: result\ndata: " + json.dumps(body) + "\n\n"
        resp = Response(gen(), mimetype="text/event-stream")
        resp.headers["Cache-Control"] = "no-cache"
        resp.headers["X-Accel-Buffering"] = "no"
        return resp

    def _stream_job(prompt, model, key, done, feature, lang):
        events = queue.Queue()

        def on_event(payload):
            events.put(("stage", payload))

        def work():
            try:
                answer, receipt = _run_job(prompt, model, on_event)
                if not receipt.get("jobId") and not str(answer).startswith("TEST MODE"):
                    events.put(("error", {"error": "No worker took that job.", "receipt": receipt}))
                else:
                    answer = _finish_answer(feature, lang, answer)
                    generics = _generic_locks(lang) if feature == "doctor" else None
                    body = _remember(key, answer, receipt, _glossary_payload(feature, lang), generics)
                    events.put(("result", body))
            except Exception as exc:
                _log_fail(feature, prompt, exc)
                raw = getattr(exc, "demo_receipt", None)
                receipt = _public_receipt(raw) if raw else None
                if receipt and receipt.get("jobId"):
                    _spend(receipt)
                message = "No worker is available for that model." if "no worker" in str(exc).lower() or "not listed" in str(exc).lower() else "AI is not available right now."
                payload = {"error": message}
                if receipt and receipt.get("jobId"):
                    payload["receipt"] = receipt
                events.put(("error", payload))
            finally:
                ai_done()
                done.set()
                with _lock:
                    _inflight.pop(key, None)
                events.put(None)

        threading.Thread(target=work, daemon=True).start()

        def gen():
            while True:
                item = events.get()
                if item is None:
                    break
                kind, payload = item
                yield f"event: {kind}\ndata: " + json.dumps(payload) + "\n\n"

        resp = Response(gen(), mimetype="text/event-stream")
        resp.headers["Cache-Control"] = "no-cache"
        resp.headers["X-Accel-Buffering"] = "no"
        return resp

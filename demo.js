/* MyICE AIVM demo. Health values stay in memory. AI calls send a feature id only. */
(function () {
  const DISK_KEYS = { myice_demo_terms: 1, myice_onboarded: 1, myice_terms_v2: 1 };
  const mem = Object.create(null);
  const originalGet = localStorage.getItem.bind(localStorage);
  const originalSet = localStorage.setItem.bind(localStorage);
  const originalRemove = localStorage.removeItem.bind(localStorage);
  const clientCache = new Map();
  const pending = new Map();
  let sample = null;
  let ready = false;
  let booted = false;
  let tourStep = -1;

  localStorage.getItem = function (key) {
    if (DISK_KEYS[key]) return originalGet(key);
    if (key && String(key).indexOf('myice_') === 0) {
      return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : null;
    }
    return originalGet(key);
  };
  localStorage.setItem = function (key, value) {
    const text = value == null ? '' : String(value);
    if (DISK_KEYS[key]) { originalSet(key, text); return; }
    if (key && String(key).indexOf('myice_') === 0) { mem[key] = text; return; }
    originalSet(key, text);
  };
  localStorage.removeItem = function (key) {
    if (key && String(key).indexOf('myice_') === 0 && !DISK_KEYS[key]) { delete mem[key]; return; }
    originalRemove(key);
  };
  localStorage.clear = function () {
    Object.keys(mem).forEach(function (k) { delete mem[k]; });
  };

  function seed(data) {
    sample = data;
    window.__demoSample = data;
    const map = {
      profile: data.profile,
      conditions: data.conditions,
      medications: data.medications,
      allergies: data.allergies,
      vitals: data.vitals,
      lab_results: data.lab_results,
      care_team: data.care_team,
      emergency_contacts: data.emergency_contacts,
      appointments: data.appointments,
      surgeries: data.surgeries,
      vaccinations: data.vaccinations,
      alerts: data.alerts,
      dnr: data.dnr
    };
    Object.keys(map).forEach(function (key) {
      mem['myice_default_' + key] = JSON.stringify(map[key]);
    });
  }

  const STAGES = [
    [1, 'Pick model'],
    [2, 'Fair worker draw'],
    [3, 'Session keys sealed'],
    [4, 'Question submitted'],
    [5, 'Worker acknowledges'],
    [6, 'Answer decrypted'],
    [7, 'Receipt']
  ];

  function receiptHtml(receipt, cached) {
    if (!receipt) return '';
    const job = receipt.jobId || '';
    const scan = receipt.lightscanUrl
      ? ' <a href="' + esc(receipt.lightscanUrl) + '" target="_blank" rel="noopener">View on Lightscan ↗</a>'
      : '';
    const link = '#' + esc(job || '—') + scan;
    const fee = receipt.feeLCAI == null ? '—' : receipt.feeLCAI;
    const secs = receipt.ms ? (receipt.ms / 1000).toFixed(1) + 's' : '—';
    const cacheLine = cached
      ? '<div class="demo-cache">Cached answer from job #' + esc(job) + '</div>'
      : '';
    return '<div class="demo-receipt">' + cacheLine +
      '<div><span>Model</span> ' + esc(receipt.model || '—') + '</div>' +
      '<div><span>Worker</span> ' + esc(receipt.worker || '—') + '</div>' +
      '<div><span>Job</span> ' + link + '</div>' +
      '<div><span>' + esc(receipt.feeLabel || 'listed fee') + '</span> ' + esc(String(fee)) + ' LCAI</div>' +
      '<div><span>Time</span> ' + esc(secs) + '</div></div>';
  }

  let flowPinned = false;
  let flowJobs = 0;

  function paintFlowToggle() {
    const btn = document.getElementById('demo-flow-toggle');
    const flow = document.getElementById('demo-flow');
    if (!btn || !flow) return;
    if (!window.matchMedia('(max-width:900px)').matches) {
      btn.textContent = 'Live job';
      return;
    }
    const open = flow.classList.contains('open') || flow.classList.contains('running');
    btn.textContent = open ? 'Live job ▾' : 'Live job ▸';
  }

  function setFlowRunning(on) {
    const flow = document.getElementById('demo-flow');
    if (!flow) return;
    if (on) flow.classList.add('running', 'open');
    else {
      flow.classList.remove('running');
      if (!flowPinned) flow.classList.remove('open');
    }
    paintFlowToggle();
  }

  function flowJobStart() {
    flowJobs += 1;
    if (flowJobs === 1) setFlowRunning(true);
  }

  function flowJobEnd() {
    flowJobs = Math.max(0, flowJobs - 1);
    if (flowJobs === 0) setFlowRunning(false);
  }

  window.demoFlowToggle = function () {
    const flow = document.getElementById('demo-flow');
    if (!flow) return;
    flowPinned = !flow.classList.contains('open');
    if (flowPinned) flow.classList.add('open');
    else flow.classList.remove('open');
    paintFlowToggle();
  };

  function resetFlow() {
    document.querySelectorAll('#demo-flow li').forEach(function (li) { li.classList.remove('on'); });
  }
  function lightFlow(ev) {
    if (!ev) return;
    const n = Number(ev.stage) || 0;
    document.querySelectorAll('#demo-flow li').forEach(function (li) {
      if (Number(li.getAttribute('data-stage')) <= n) li.classList.add('on');
    });
  }

  function parseSse(block) {
    let event = 'message';
    let data = '';
    block.split('\n').forEach(function (line) {
      if (line.indexOf('event:') === 0) event = line.slice(6).trim();
      else if (line.indexOf('data:') === 0) data += line.slice(5).trim();
    });
    let parsed = {};
    try { parsed = data ? JSON.parse(data) : {}; } catch (e) { parsed = {}; }
    return { event: event, data: parsed };
  }

  function demoCall(body, onStage) {
    const key = JSON.stringify(body);
    if (clientCache.has(key)) {
      const hit = Object.assign({}, clientCache.get(key), { cached: true });
      if (onStage) onStage({ stage: 7, name: 'receipt', cached: true, jobId: hit.receipt && hit.receipt.jobId });
      return Promise.resolve(hit);
    }
    if (pending.has(key)) return pending.get(key);
    flowJobStart();
    const job = fetch(BACKEND + '/api/demo?stream=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(async function (res) {
      const ctype = res.headers.get('content-type') || '';
      if (ctype.indexOf('text/event-stream') === -1) {
        const data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw Object.assign(new Error(data.error || 'AI is not available right now.'), { payload: data });
        if (data && data.answer) clientCache.set(key, data);
        return data;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let result = null;
      let error = null;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        buf += dec.decode(step.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const parsed = parseSse(buf.slice(0, idx));
          buf = buf.slice(idx + 2);
          if (parsed.event === 'stage' && onStage) onStage(parsed.data);
          if (parsed.event === 'result') result = parsed.data;
          if (parsed.event === 'error') error = parsed.data;
        }
      }
      if (error) throw Object.assign(new Error(error.error || 'AI is not available right now.'), { payload: error });
      if (!result) throw new Error('AI is not available right now.');
      clientCache.set(key, result);
      return result;
    });
    pending.set(key, job);
    job.finally(function () { pending.delete(key); flowJobEnd(); });
    return job;
  }

  const KNOWN_PAIR = 'Known pair in this sample: Coumadin (warfarin) + Advil (ibuprofen), bleeding risk. Written by the demo, not by AI.';

  function knownPairHtml() {
    return '<div class="demo-receipt">' + esc(KNOWN_PAIR) + '</div>';
  }

  function namesKnownPair(text) {
    const t = String(text || '').toLowerCase();
    const thinner = t.indexOf('coumadin') !== -1 || t.indexOf('warfarin') !== -1;
    const nsaid = t.indexOf('advil') !== -1 || t.indexOf('ibuprofen') !== -1;
    return thinner && nsaid;
  }

  function stripFiller(raw) {
    let lines = String(raw || '').replace(/\r\n/g, '\n').replace(/\*\*/g, '').replace(/__/g, '').split('\n');
    const only = /^(?:sure|okay|ok|certainly|of course|absolutely|here(?:'s| is| are)(?: the)?(?: response| responses)?|below is the response|below are the responses)[:.!]?\s*$/i;
    const lead = /^(?:sure|okay|ok|certainly|of course|absolutely)[,!]?\s+/i;
    const here = /^(?:here(?:'s| is| are)|below is|below are)\s+(?:the\s+)?(?:response|responses|answer|answers|written text)\s*[:.\-–—]?\s*/i;
    let guard = 0;
    while (lines.length && lines[0].trim() === '') lines.shift();
    while (lines.length && guard < 6) {
      const first = lines[0].trim().replace(/^#+\s*/, '');
      if (only.test(first)) { lines.shift(); guard += 1; continue; }
      const next = first.replace(lead, '').replace(here, '').trim();
      if (next !== first) {
        if (next) lines[0] = next;
        else lines.shift();
        guard += 1;
        continue;
      }
      lines[0] = first;
      break;
    }
    return lines.join('\n').trim();
  }

  const REASON_START = /^(?:Need to|We need|The user|Let's)\b/;
  const NOTES_ONLY = 'The model returned only its working notes. The receipt below is still valid.';

  function startsReason(text) {
    const line = String(text || '').trim().split('\n')[0].trim();
    return REASON_START.test(line);
  }

  function sentenceKey(sentence) {
    return String(sentence || '').toLowerCase().replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim();
  }

  function spaceAndDedupeSentences(text) {
    const src = String(text || '').replace(/([.!?])(?=\p{L})/gu, '$1 ');
    const seen = [];
    const lines = src.split('\n').map(function (line) {
      let current = line.trim();
      if (!current) return '';
      const compact = current.replace(/\s+/g, ' ');
      const half = Math.floor(compact.length / 2);
      if (half >= 8) {
        const left = compact.slice(0, half).trim();
        const right = compact.slice(half).trim();
        if (sentenceKey(left) && sentenceKey(left) === sentenceKey(right)) current = left;
      }
      const kept = [];
      current.split(/(?<=[.!?])\s+/).forEach(function (bit) {
        const sentence = bit.trim();
        if (!sentence) return;
        const key = sentenceKey(sentence);
        if (!key || seen.indexOf(key) !== -1) return;
        seen.push(key);
        kept.push(sentence);
      });
      return kept.join(' ');
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function dropReasonAndDupes(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    if (startsReason(text)) {
      const lines = text.split('\n');
      let i = 0;
      while (i < lines.length && lines[i].trim() !== '') i += 1;
      while (i < lines.length && lines[i].trim() === '') i += 1;
      const rest = lines.slice(i).join('\n').trim();
      if (rest) {
        text = rest;
      } else {
        const paras = text.split(/\n\s*\n/).map(function (part) { return part.trim(); }).filter(Boolean);
        const lastPara = paras.length ? paras[paras.length - 1] : '';
        const nonEmpty = text.split('\n').map(function (line) { return line.trim(); }).filter(Boolean);
        const lastLine = nonEmpty.length ? nonEmpty[nonEmpty.length - 1] : '';
        if (lastPara && !startsReason(lastPara)) text = lastPara;
        else if (lastLine && !startsReason(lastLine)) text = lastLine;
        else return NOTES_ONLY;
      }
    }
    const seen = [];
    text.split(/\n\s*\n/).forEach(function (part) {
      const para = part.trim();
      if (para && seen.indexOf(para) === -1) seen.push(para);
    });
    return spaceAndDedupeSentences(seen.join('\n\n'));
  }

  function cleanAnswer(text, feature) {
    let raw = stripFiller(text);
    if (feature === 'doctor') {
      const parts = raw.split(/PART\s*2\s*[:.\-–—]?\s*/i);
      if (parts.length > 1) {
        raw = parts.slice(1).join('\n');
        raw = raw.split(/PART\s*1\s*[:.\-–—]?/i)[0];
      } else {
        raw = raw.split('\n').filter(function (line) {
          const t = line.trim();
          if (/^PART\s*1\b/i.test(t)) return false;
          if (/^[^.\n]{1,48}\s*=\s*[^.\n]{1,48}$/.test(t)) return false;
          return true;
        }).join('\n');
      }
      raw = raw.replace(/PART\s*\d+\s*[:.\-–—]?\s*/gi, '');
      raw = raw.split('\n').filter(function (line) {
        const t = line.trim();
        if (/^(?:nombres de marcas|noms de marque|markennamen|nomi commerciali|nomes de marca)\b/i.test(t)) return false;
        if (t.toLowerCase().indexOf('brand names') !== -1) return false;
        return true;
      }).join('\n');
      raw = stripFiller(raw);
    }
    if (feature === 'document') {
      const cat = /CATEGORY\s*:\s*([^\n]+)/i.exec(raw);
      const sum = /SUMMARY\s*:\s*([\s\S]+)/i.exec(raw);
      const category = (cat ? cat[1] : (/prescription/i.test(raw) ? 'Prescriptions' : 'Lab Results')).trim();
      let summary = sum ? sum[1] : raw.replace(/CATEGORY\s*:[^\n]*/ig, '');
      summary = dropReasonAndDupes(stripFiller(summary));
      return ('Filed under: ' + category + '\n' + summary).trim();
    }
    return dropReasonAndDupes(raw);
  }

  function glossaryNotes(data) {
    const answer = String((data && data.answer) || '').toLowerCase();
    const rows = (data && data.glossary) || [];
    return rows.filter(function (row) {
      const term = String((row && row.term) || '').toLowerCase();
      return term && answer.indexOf(term) === -1;
    }).map(function (row) {
      return '<div class="demo-receipt">Check: "' + esc(row.en) + '" should read "' + esc(row.term) + '".</div>';
    }).join('');
  }

  function briefCheckHtml(text) {
    const lines = String(text || '').split('\n');
    const line1 = (lines[0] || '').toLowerCase();
    const line3 = lines.slice(2).join(' ').toLowerCase();
    const missed = [];
    if (line1.indexOf('atrial fibrillation') === -1 && line1.indexOf('afib') === -1) missed.push('Atrial fibrillation');
    const diabetes = line1.indexOf('type 2 diabetes') !== -1 || line1.indexOf('type-2 diabetes') !== -1 || line1.indexOf('type ii diabetes') !== -1 || (line1.indexOf('diabetes') !== -1 && (line1.indexOf('type 2') !== -1 || line1.indexOf('type ii') !== -1));
    if (!diabetes) missed.push('Type 2 diabetes');
    if (line1.indexOf('hypertension') === -1) missed.push('Hypertension');
    if (line1.indexOf('hypothyroid') === -1) missed.push('Hypothyroidism');
    if (line1.indexOf('osteoarthritis') === -1) missed.push('Osteoarthritis');
    if (line1.indexOf('blood thinner') === -1 && line1.indexOf('warfarin') === -1) missed.push('ON BLOOD THINNERS');
    if (line3.indexOf('jordan demo') === -1) missed.push('Jordan Demo');
    if (line3.indexOf('o+') === -1 && line3.indexOf('o +') === -1 && line3.indexOf('o positive') === -1) missed.push('O+');
    if (!missed.length) return '<div class="demo-receipt">✓ all 5 conditions, the blood-thinner alert, Jordan Demo, and O+</div>';
    return '<div class="demo-receipt">✗ missed: ' + esc(missed.join(', ')) + '</div>';
  }

  function answerBlock(title, data, feature, opts) {
    opts = opts || {};
    const cached = !!(data && data.cached);
    const raw = (data && data.answer) || '';
    const shown = feature === 'brief' ? tidyBrief(raw) : cleanAnswer(raw, feature);
    const pair = opts.pair
      ? '<div class="demo-receipt">' + (namesKnownPair(shown) ? '✓ named the known pair' : '✗ did not name the known pair') + '</div>'
      : '';
    const briefLine = feature === 'brief' ? briefCheckHtml(shown) : '';
    return '<div class="card demo-answer"><strong>' + esc(title) + '</strong>' +
      '<div class="demo-answer-text">' + esc(shown) + '</div>' +
      briefLine + glossaryNotes(data) + pair +
      receiptHtml(data && data.receipt, cached) + '</div>';
  }

  function showError(el, err) {
    const msg = (err && err.message) ? err.message : 'AI is not available right now.';
    if (el) el.innerHTML = '<div class="demo-error">' + esc(msg) + '</div>';
  }

  async function runFeature(body, mount, title, opts) {
    opts = opts || {};
    resetFlow();
    if (mount) mount.innerHTML = '<div class="demo-wait">Asking the AIVM… the draw usually takes under a minute.</div>';
    try {
      const data = await demoCall(body, lightFlow);
      if (mount) mount.innerHTML = answerBlock(title, data, body.feature, opts) + (opts.after || '');
      return data;
    } catch (err) {
      showError(mount, err);
      throw err;
    }
  }

  window.demoAsk = function (questionId) {
    const mount = document.getElementById('demo-ask-out');
    runFeature({ feature: 'ask', questionId: questionId }, mount, 'Sample question').catch(function () {});
  };

  window.demoTranslate = function (lang) {
    const mount = document.getElementById('demo-trans-out');
    runFeature({ feature: 'translate', lang: lang }, mount, 'Emergency card · ' + lang).catch(function () {});
  };

  function tidyBrief(text) {
    let raw = String(text || '').replace(/\r\n/g, '\n').replace(/\*\*/g, '').replace(/__/g, '').trim();
    const lead = /^(?:sure|okay|ok|certainly|of course|absolutely)[,!]?\s+/i;
    const phrase = /^(?:here(?:'s| is)|below is|this is)\s+(?:the\s+|a\s+|your\s+)?(?:written\s+text|3-line\s+brief|three-line\s+brief|brief|text)\s*[:.\-–—]?\s*/i;
    const only = /^(?:here(?:'s| is)|below is|this is)\s+(?:the\s+|a\s+|your\s+)?(?:written\s+text|3-line\s+brief|three-line\s+brief|brief|text)\s*[:.\-–—]?\s*$/i;
    for (let n = 0; n < 4; n++) {
      const next = raw.replace(lead, '').replace(phrase, '').trim();
      if (next === raw) break;
      raw = next;
    }
    raw = spaceAndDedupeSentences(raw);
    let lines = raw.split('\n').map(function (line) { return line.trim(); }).filter(Boolean);
    while (lines.length && (only.test(lines[0]) || /^(?:sure|okay|ok|certainly|of course|absolutely)[,!.]?\s*$/i.test(lines[0]))) {
      lines.shift();
    }
    if (lines.length === 1) {
      const bits = lines[0].split(/(?<=[.!?])\s+/).map(function (part) { return part.trim(); }).filter(Boolean);
      if (bits.length > 1) lines = bits;
    }
    return lines.slice(0, 3).join('\n');
  }

  window.demoBrief = function () {
    const mount = document.getElementById('demo-brief-out');
    runFeature({ feature: 'brief' }, mount, '3-line brief').then(function () {
      const text = mount && mount.querySelector('.demo-answer-text');
      if (text) text.textContent = tidyBrief(text.textContent);
    }).catch(function () {});
  };

  window.demoInteractions = async function () {
    const mount = document.getElementById('interaction-result') || document.getElementById('demo-ix-out');
    try {
      await runFeature({ feature: 'interactions' }, mount, 'Sample medication list', { pair: true, after: knownPairHtml() });
    } catch (e) {}
  };

  window.demoCompare = async function (questionId) {
    const mount = document.getElementById('demo-compare-out');
    const q = questionId || (document.getElementById('demo-q') && document.getElementById('demo-q').value) || 'q1';
    resetFlow();
    if (mount) mount.innerHTML = '<div class="demo-wait">Two draws at the same time…</div>';
    const models = ['mistral-small:24b', 'gemma4:26b'];
    const showPair = q === 'q2';
    const cards = await Promise.all(models.map(async function (model) {
      try {
        const data = await demoCall({ feature: 'compare', questionId: q, model: model }, lightFlow);
        return answerBlock(model, data, 'compare', { pair: showPair });
      } catch (err) {
        const msg = esc((err && err.message) || 'No worker is available for that model.');
        return '<div class="card demo-answer"><strong>' + esc(model) + '</strong><div class="demo-error">' + msg +
          '</div><div class="demo-alt">Try another live model: ' +
          '<button class="btn btn-secondary" onclick="demoCompareModel(\'' + q + '\',\'gemma4:e2b\')">gemma4:e2b</button> ' +
          '<button class="btn btn-secondary" onclick="demoCompareModel(\'' + q + '\',\'gpt-oss:20b\')">gpt-oss:20b</button></div></div>';
      }
    }));
    if (mount) mount.innerHTML = '<div class="demo-compare">' + cards.join('') + '</div>' + (showPair ? knownPairHtml() : '');
  };

  window.demoCompareModel = async function (questionId, model) {
    const mount = document.getElementById('demo-compare-out');
    const box = document.createElement('div');
    if (mount) mount.appendChild(box);
    try {
      const data = await demoCall({ feature: 'compare', questionId: questionId, model: model }, lightFlow);
      box.innerHTML = answerBlock(model, data, 'compare', { pair: questionId === 'q2' });
    } catch (err) {
      showError(box, err);
    }
  };

  function fileSummary(docId, data) {
    const answer = cleanAnswer((data && data.answer) || '', 'document');
    const category = /prescription/i.test(answer) ? 'Prescriptions' : 'Lab Results';
    const name = docId === 'rx' ? 'Sample prescription label' : 'Sample lab report';
    const items = gd('documents', []);
    items.push({
      id: uid(),
      name: name,
      category: category,
      date: '2026-11-02',
      notes: 'Fictional sample. ' + answer.slice(0, 500)
    });
    sd('documents', items);
    if (typeof renderDocuments === 'function') renderDocuments();
  }

  window.demoDoc = async function (docId) {
    const local = document.getElementById('demo-doc-local');
    const mount = document.getElementById('demo-doc-out');
    const url = docId === 'rx' ? 'demo/prescription.png' : 'demo/lab-report.pdf';
    const filename = docId === 'rx' ? 'prescription.png' : 'lab-report.pdf';
    const type = docId === 'rx' ? 'image/png' : 'application/pdf';
    if (local) local.textContent = 'Reading the sample on this device…';
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Sample file missing');
      const blob = await res.blob();
      const file = new File([blob], filename, { type: type });
      const text = await readFileToText(file, function (msg) {
        if (local) local.textContent = msg;
      });
      if (local) local.textContent = text || 'The reader returned no text.';
    } catch (err) {
      if (local) local.textContent = (err && err.message) ? err.message : 'Could not read the sample on this device.';
    }
    try {
      const filed = docId === 'rx' ? 'Sample prescription label (photo)' : 'Sample lab report (PDF)';
      const data = await runFeature({ feature: 'document', docId: docId }, mount, filed);
      fileSummary(docId, data);
    } catch (e) {}
  };

  function englishDoctor() {
    const p = sample.profile;
    const meds = sample.medications.map(function (m) {
      return '<li><strong>' + esc(m.name) + '</strong> (' + esc(m.generic) + ') — ' +
        esc(m.dose) + ', ' + esc(m.freq) + ', for ' + esc(m.purpose) +
        ' <span class="demo-generic" data-brand="' + esc(m.name) + '"></span></li>';
    }).join('');
    const cond = sample.conditions.map(function (c) { return esc(c.name); }).join(', ');
    const allergy = sample.allergies.map(function (a) { return esc(a.name) + ' (' + esc(a.severity) + ')'; }).join(', ');
    const surg = sample.surgeries.map(function (s) { return esc(s.name) + ' (' + esc(s.date) + ')'; }).join(', ');
    const vax = sample.vaccinations.map(function (v) { return esc(v.name) + ' ' + esc(v.date); }).join(', ');
    return '<h3>English · fictional sample</h3>' +
      '<p><strong>' + esc(p.name) + '</strong> · born ' + esc(p.dob) + ' · blood ' + esc(p.bloodType) +
      ' · organ donor ' + esc(p.organDonor) + '</p>' +
      '<p><strong>Conditions.</strong> ' + cond + '</p>' +
      '<p><strong>Medications.</strong></p><ul>' + meds + '</ul>' +
      '<p><strong>Allergies.</strong> ' + allergy + '</p>' +
      '<p><strong>Past surgery.</strong> ' + surg + '</p>' +
      '<p><strong>Vaccinations.</strong> ' + vax + '</p>' +
      '<p class="demo-verify">AI translation: verify doses and names with the original.</p>';
  }

  function foldName(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  }

  function sameGeneric(got, want) {
    if (!got || !want) return false;
    return got === want || got.indexOf(want) !== -1 || want.indexOf(got) !== -1;
  }

  function markGenerics(data) {
    if (!sample) return;
    const answer = (data && data.answer) || '';
    const locks = (data && data.generics) || {};
    sample.medications.forEach(function (m) {
      const slot = document.querySelector('.demo-generic[data-brand="' + m.name + '"]');
      if (!slot) return;
      const re = new RegExp(m.name + '\\s*=\\s*([\\p{L}][\\p{L} \\-]*)', 'iu');
      const found = re.exec(answer);
      const raw = found ? found[1].trim() : '';
      const got = foldName(raw);
      const english = foldName(m.generic);
      const locked = foldName(locks[m.name]);
      if (sameGeneric(got, english) || sameGeneric(got, locked)) {
        slot.textContent = '✓ ' + m.generic;
      } else if (raw) {
        slot.textContent = 'AI said ' + raw;
      } else {
        slot.textContent = '';
      }
    });
  }

  window.demoDoctor = function (lang) {
    const mount = document.getElementById('demo-doctor-tr');
    const en = document.getElementById('demo-doctor-en');
    if (en && sample) en.innerHTML = englishDoctor();
    runFeature({ feature: 'doctor', lang: lang }, mount, LANG_NAME[lang] || lang).then(function (data) {
      markGenerics(data);
      if (mount) {
        const note = document.createElement('p');
        note.className = 'demo-verify';
        note.textContent = 'AI translation: verify doses and names with the original.';
        mount.appendChild(note);
      }
    }).catch(function () {});
  };

  window.demoPrintDoctor = function () {
    showSection('doctor');
    setTimeout(function () { window.print(); }, 50);
  };

  const LANG_NAME = {
    es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese',
    zh: 'Chinese', ja: 'Japanese', ar: 'Arabic', hi: 'Hindi', th: 'Thai'
  };
  const CARD_LANGS = ['es', 'fr', 'zh', 'ar', 'hi'];
  const DOC_LANGS = ['es', 'fr', 'de', 'it', 'pt', 'zh', 'ja', 'ar', 'hi', 'th'];

  function langButtons(langs, fn) {
    return langs.map(function (code) {
      return '<button class="btn btn-secondary" onclick="' + fn + '(\'' + code + '\')">' + esc(LANG_NAME[code]) + '</button>';
    }).join(' ');
  }

  window.demoOpenBackup = function () {
    if (typeof showSection === 'function') showSection('showcase');
    setTimeout(function () {
      const out = document.getElementById('demo-backup-out');
      demoBackup('demo-backup-out');
      if (out && out.scrollIntoView) out.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  window.demoBackup = async function (mountId) {
    const mount = document.getElementById(mountId || 'demo-backup-out');
    if (!sample) { if (mount) mount.textContent = 'Sample not loaded.'; return; }
    if (mount) mount.textContent = 'Encrypting the original sample in this browser…';
    try {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = new TextEncoder().encode(JSON.stringify(sample));
      const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, plain));
      const preview = Array.from(cipher.slice(0, 24)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      if (mount) {
        mount.innerHTML = '<ol class="demo-steps"><li>Start from the original fictional sample. Edits on this page are not included.</li>' +
          '<li>Encrypt it in the browser (AES-GCM). The key stays on this page.</li>' +
          '<li>Ciphertext starts ' + esc(preview) + '… (' + cipher.length + ' bytes).</li>' +
          '<li>Walkthrough only. This pass does not submit a transaction.</li></ol>';
      }
    } catch (err) {
      if (mount) mount.textContent = 'Could not encrypt the sample in the browser.';
    }
  };

  const TOUR = [
    { section: 'dashboard', text: 'MyICE demonstrates private AI on a decentralized network: a random worker draw, an encrypted session, and a public on-chain receipt. Alex Demo is fictional.' },
    { section: 'showcase', text: 'Ask a preset question. The receipt and the side panel use the real job, not a timer.' },
    { emergency: true, text: 'The emergency card is the sample patient. Translate it, or make the 3-line brief. Repeat taps use the cached answer.' },
    { section: 'medications', text: 'The interaction check runs on the sample list. Coumadin (warfarin) and Advil (ibuprofen) are the pair.' },
    { section: 'documents', text: 'Pick the sample lab PDF or the sample photo. The reader stays on this device. AI receives only the sample id.' },
    { section: 'showcase', text: 'The same preset question can go to two models at once. Each card is its own draw.' },
    { section: 'builder', text: 'How MyICE calls the AIVM: the real steps, with the private key left out.' },
    { section: 'doctor', text: 'Doctor abroad is one page a clinician can read. Pick a language, then print it from the browser.' }
  ];

  function paintTour() {
    const bar = document.getElementById('demo-tour');
    if (!bar) return;
    if (tourStep < 0) { bar.style.display = 'none'; return; }
    const step = TOUR[tourStep];
    bar.style.display = 'flex';
    bar.querySelector('.demo-tour-text').textContent = 'Tour ' + (tourStep + 1) + ' of ' + TOUR.length + '. ' + step.text;
  }

  window.demoStartTour = function () {
    tourStep = 0;
    showSection('dashboard');
    paintTour();
  };
  window.demoTourNext = function () {
    if (tourStep < 0) return;
    tourStep += 1;
    if (tourStep >= TOUR.length) { tourStep = -1; paintTour(); return; }
    const step = TOUR[tourStep];
    if (step.emergency) showEmergency();
    else showSection(step.section);
    paintTour();
  };
  window.demoTourClose = function () {
    tourStep = -1;
    paintTour();
  };

  function installChrome() {
    if (document.getElementById('demo-flow')) return;
    const main = document.getElementById('main-content');
    if (!main) return;
    const flow = document.createElement('aside');
    flow.id = 'demo-flow';
    flow.innerHTML = '<button type="button" class="demo-flow-title" id="demo-flow-toggle" onclick="demoFlowToggle()">Live job ▸</button><ol>' +
      STAGES.map(function (s) { return '<li data-stage="' + s[0] + '">' + s[1] + '</li>'; }).join('') +
      '</ol><p>The question is encrypted to the drawn worker in transit; the MyICE server builds the prompt, so it also sees the demo text.</p>';
    main.insertBefore(flow, main.firstChild);

    const tour = document.createElement('div');
    tour.id = 'demo-tour';
    tour.innerHTML = '<div class="demo-tour-text"></div><button class="btn btn-primary" onclick="demoTourNext()">Next</button><button class="btn btn-secondary" onclick="demoTourClose()">Close</button>';
    document.body.appendChild(tour);

    main.insertAdjacentHTML('beforeend',
      '<div class="section" id="section-showcase"><div class="section-title"><span class="title-icon">✦</span> AIVM showcase</div>' +
      '<div class="card"><div class="card-title">Preset questions</div><p>These three questions are fixed. Nothing typed on this page is sent.</p>' +
      '<div class="demo-btns"><button class="btn btn-primary" onclick="demoAsk(\'q1\')">What should a responder know first?</button>' +
      '<button class="btn btn-secondary" onclick="demoAsk(\'q2\')">Which medicines interact?</button>' +
      '<button class="btn btn-secondary" onclick="demoAsk(\'q3\')">List the medicines</button></div><div id="demo-ask-out"></div></div>' +
      '<div class="card"><div class="card-title">Two models, one question</div>' +
      '<div class="demo-btns"><select id="demo-q" class="select"><option value="q1">What should a responder know first?</option><option value="q2">Which medicines interact?</option><option value="q3">List the medicines</option></select>' +
      '<button class="btn btn-primary" onclick="demoCompare()">Run mistral-small:24b and gemma4:26b</button></div>' +
      '<p>Listed fees 0.05 and 0.04 LCAI. If a model has no worker, the card says so.</p><div id="demo-compare-out"></div></div>' +
      '<div class="card"><div class="card-title">Encrypted backup (demo)</div>' +
      '<button class="btn btn-secondary" onclick="demoBackup()">Encrypted Backup (demo)</button><div id="demo-backup-out"></div></div></div>' +

      '<div class="section" id="section-doctor"><div class="section-title"><span class="title-icon">🌍</span> Doctor abroad</div>' +
      '<p class="demo-lead">One page for the fictional sample. Brand names differ by country, so each medicine shows its generic name. A check mark means the model named the same generic that is stored in the sample.</p>' +
      '<div class="demo-btns">' + langButtons(DOC_LANGS, 'demoDoctor') +
      '<button class="btn btn-primary" onclick="demoPrintDoctor()">Print / save as PDF</button></div>' +
      '<div class="demo-doctor-grid"><div id="demo-doctor-en"></div><div id="demo-doctor-tr"><p>Pick a language. The English page stays on the left.</p></div></div></div>' +

      '<div class="section" id="section-builder"><div class="section-title"><span class="title-icon">🛠️</span> How MyICE calls the AIVM</div>' +
      '<p class="demo-lead">The same seven stages as the live panel. Snippets are trimmed from <code>aivm_client.py</code>. Wallet keys and environment values are not on this page.</p>' +
      '<div class="card"><div class="card-title">1. List models</div><pre class="demo-code">r = req.get(f"{AIVM_GATEWAY}/api/models", timeout=15)\nmodels = r.json().get("models", [])</pre></div>' +
      '<div class="card"><div class="card-title">2. Fair worker draw</div><pre class="demo-code">draw = api_json("POST", "/api/sessions/sortition/request",\n                json_body={"modelId": model["id"]})</pre></div>' +
      '<div class="card"><div class="card-title">3. Seal the session key (ECDH)</div><pre class="demo-code">session_key = secrets.token_bytes(32)\nenc_worker = _ecdh_wrap(session_key, _decode_pubkey(draw["workerEncryptionKey"]))\nopened = api_json("POST", f"/api/sessions/sortition/{req_id}/keys",\n                  json_body={"encWorkerKey": enc_worker_hex,\n                             "encDisputerKey": enc_disputer_hex})</pre></div>' +
      '<div class="card"><div class="card-title">4. Submit the encrypted prompt</div><pre class="demo-code">submitted = api_json("POST", f"/api/sessions/{session_id}/messages",\n                     json_body={"blobHash": blob_hash})\njob_id = submitted.get("jobId")</pre></div>' +
      '<div class="card"><div class="card-title">5–7. Ack, decrypt, receipt</div><pre class="demo-code"># Job state 1 is acknowledged. The relay decrypts chunks with the session key.\n# If the relay drops, _chain_answer reads the JobCompleted blob.\nchain_text = self._chain_answer(job_id, session_key, from_block)</pre>' +
      '<div class="demo-links"><a class="tap-row" href="https://docs.lightchain.ai/" target="_blank" rel="noopener">Lightchain docs</a><a class="tap-row" href="https://orcaappbuilder.win/" target="_blank" rel="noopener">OrcaAppBuilder</a></div></div></div>'
    );

    const nav = document.querySelector('.sidebar-scroll');
    const ai = document.querySelector('[data-section="ai-chat"]');
    if (ai && ai.parentNode) {
      ai.insertAdjacentHTML('afterend',
        '<div class="nav-item" data-section="showcase" onclick="navTo(\'showcase\')"><span class="nav-icon">✦</span> AIVM showcase</div>' +
        '<div class="nav-item" data-section="doctor" onclick="navTo(\'doctor\')"><span class="nav-icon">🌍</span> Doctor abroad</div>' +
        '<div class="nav-item" data-section="builder" onclick="navTo(\'builder\')"><span class="nav-icon">🛠️</span> How it calls the AIVM</div>'
      );
    }

    const title = document.querySelector('#section-dashboard .section-title');
    if (title) {
      title.insertAdjacentHTML('afterend',
        '<div class="card" id="demo-explainer"><p>MyICE demonstrates private AI on a decentralized network: a random worker draw, an encrypted session, and a public on-chain receipt. The record is a fictional sample named Alex Demo.</p>' +
        '<button class="btn btn-primary" onclick="demoStartTour()">Start the tour</button></div>'
      );
    }
    const actions = document.querySelector('#section-dashboard .card .btn-secondary');
    const actionCol = document.querySelector('#section-dashboard .card div[style*="flex-direction:column"]');
    if (actionCol) {
      actionCol.insertAdjacentHTML('beforeend', '<button class="btn btn-secondary" onclick="navTo(\'doctor\')" style="width:100%;justify-content:center">🌍 Doctor abroad</button>');
    }

    const em = document.getElementById('emergency-overlay');
    if (em && !em.querySelector('.demo-banner')) {
      em.insertAdjacentHTML('afterbegin', '<div class="demo-banner"><span class="demo-banner-full">🧪 DEMO — proof of concept for the Lightchain AIVM. Do not enter real medical information.</span><span class="demo-banner-short">🧪 DEMO: fictional data. Don&#39;t enter real medical info.</span></div>');
    }
    const ob = document.querySelector('#onboarding-overlay .ob-header');
    if (ob && !ob.querySelector('.demo-banner')) {
      ob.insertAdjacentHTML('afterbegin', '<div class="demo-banner"><span class="demo-banner-full">🧪 DEMO — proof of concept for the Lightchain AIVM. Do not enter real medical information.</span><span class="demo-banner-short">🧪 DEMO: fictional data. Don&#39;t enter real medical info.</span></div>');
    }

    const docs = document.getElementById('section-documents');
    if (docs && !document.getElementById('demo-doc-tools')) {
      const card = docs.querySelector('.card');
      if (card) {
        card.insertAdjacentHTML('afterbegin',
          '<div id="demo-doc-tools"><div class="card-title">Sample files only</div>' +
          '<p>The general file picker is off. These two files ship with the demo. The text below is read on this device and is not uploaded.</p>' +
          '<div class="demo-btns"><button class="btn btn-primary" onclick="demoDoc(\'lab\')">Sample lab PDF</button>' +
          '<button class="btn btn-secondary" onclick="demoDoc(\'rx\')">Sample prescription photo</button></div>' +
          '<pre id="demo-doc-local" class="demo-code"></pre><div id="demo-doc-out"></div></div>'
        );
      }
    }
    const fileInput = document.getElementById('doc-file');
    if (fileInput && fileInput.closest('.form-group')) fileInput.closest('.form-group').style.display = 'none';
    const notes = document.getElementById('doc-notes');
    if (notes && notes.closest('.form-group')) notes.closest('.form-group').style.display = 'none';
    const analyze = document.getElementById('btn-analyze-doc');
    if (analyze) analyze.style.display = 'none';

    const chatIntro = document.querySelector('#section-ai-chat .card p');
    if (chatIntro) chatIntro.textContent = 'Preset questions only. Typing and the microphone do not send anything in this demo.';
    const chatRow = document.getElementById('ai-chat-compose');
    if (chatRow) chatRow.style.display = 'none';
    const chatClear = document.getElementById('ai-chat-clear');
    if (chatClear) chatClear.style.display = 'none';
    const chatBox = document.getElementById('ai-chat-messages');
    if (chatBox && !document.getElementById('demo-chat-presets')) {
      chatBox.insertAdjacentHTML('afterend',
        '<div id="demo-chat-presets" class="demo-btns"><button class="btn btn-primary" onclick="demoAsk(\'q1\')">What should a responder know first?</button>' +
        '<button class="btn btn-secondary" onclick="demoAsk(\'q2\')">Which medicines interact?</button>' +
        '<button class="btn btn-secondary" onclick="demoAsk(\'q3\')">List the medicines</button></div>'
      );
    }

    const ix = document.getElementById('btn-interactions');
    if (ix) ix.setAttribute('onclick', 'demoInteractions()');
    const ixHint = document.getElementById('interactions-hint');
    if (ixHint) ixHint.textContent = 'Sample list. Listed fee 0.05 LCAI.';

    const acct = document.getElementById('acct-header-btn');
    if (acct) {
      acct.disabled = true;
      acct.title = 'Not in the demo';
      const label = document.getElementById('acct-header-label');
      if (label) label.textContent = 'Not in the demo';
    }
    const premium = document.getElementById('btn-toggle-premium');
    if (premium) {
      premium.disabled = true;
      premium.textContent = 'Not in the demo';
    }
    document.querySelectorAll('button').forEach(function (btn) {
      if (btn.id === 'acct-header-btn' || btn.id === 'btn-clear-data' || btn.id === 'btn-erase-record') return;
      const go = btn.getAttribute('onclick') || '';
      if (go.indexOf('eraseBlockchainRecord') !== -1 || go.indexOf('openPaymentModal') !== -1 || go.indexOf('openAcctModal') !== -1 || go.indexOf('clearAllData') !== -1) {
        btn.disabled = true;
        btn.textContent = 'Not in the demo';
        btn.setAttribute('onclick', 'demoNotAvailable()');
      }
    });
    paintBackupLabel();
    paintFlowToggle();
    sealDemo();

    const emTools = document.getElementById('em-body');
    if (emTools && !document.getElementById('demo-em-slot')) {
      /* filled after each emergency render */
    }
  }

  function decorateEmergency() {
    const body = document.getElementById('em-body');
    if (!body || document.getElementById('demo-em-tools')) return;
    const bar = document.createElement('div');
    bar.id = 'demo-em-tools';
    bar.innerHTML = '<div class="card"><div class="card-title">Sample card tools</div>' +
      '<div class="demo-btns"><button class="btn btn-primary" onclick="demoBrief()">3-line brief</button>' +
      langButtons(CARD_LANGS, 'demoTranslate') + '</div>' +
      '<details class="em-key"><summary>How the emergency key works</summary>' +
      '<p>In this demo the emergency link keeps its key in the address fragment. The browser does not send that fragment to the server. There is no login. Encrypted Backup is a walkthrough of the sample on this device. It does not keep a copy for other devices.</p></details>' +
      '<div id="demo-brief-out"></div><div id="demo-trans-out"></div></div>';
    body.appendChild(bar);
  }

  window.demoNotAvailable = function () {
    showToast('Not in the demo');
  };

  function relockDemo() {
    const btn = document.getElementById('acct-header-btn');
    const label = document.getElementById('acct-header-label');
    if (btn) {
      btn.disabled = true;
      btn.title = 'Not in the demo';
      btn.onclick = function () { showToast('Not in the demo'); };
    }
    if (label) label.textContent = 'Not in the demo';
    document.querySelectorAll('button').forEach(function (node) {
      if (node.id === 'btn-clear-data' || node.id === 'btn-erase-record') return;
      const go = node.getAttribute('onclick') || '';
      if (go.indexOf('eraseBlockchainRecord') !== -1 || go.indexOf('openPaymentModal') !== -1 || go.indexOf('clearAllData') !== -1) {
        node.disabled = true;
        node.textContent = 'Not in the demo';
        node.setAttribute('onclick', 'demoNotAvailable()');
      }
    });
    sealDemo();
  }
  const _acctBtn = updateAcctHeaderBtn;
  updateAcctHeaderBtn = function () { _acctBtn(); relockDemo(); };
  const _loadSettings = loadSettingsPage;
  loadSettingsPage = function () { _loadSettings(); relockDemo(); };

  hasAiAccess = function () { return true; };
  ensureAiNotice = function () { return Promise.resolve(localStorage.getItem('myice_demo_terms') === '2026-12-12-demo' || localStorage.getItem('myice_terms_v2') === '2026-12-12-demo'); };
  hasHealthConsent = function () { return true; };
  updateVaultBanner = function () {
    const el = document.getElementById('vault-status-banner');
    if (el) { el.style.display = 'none'; el.textContent = ''; }
  };
  openAcctModal = function () { showToast('Not in the demo'); };
  closeAcctModal = function () {};
  switchAcctTab = function () {};
  openPinModal = function () {};
  showIdentityModal = function () {};
  showSyncOverlay = function () {};
  showUpgradeToast = function () { showToast('Not in the demo'); };
  obFinish = function () { if (typeof obStep1Next === 'function') obStep1Next(); };
  openPaymentModal = function () { showToast('Not in the demo'); };
  eraseBlockchainRecord = function () { showToast('Not in the demo'); };
  clearAllData = function () { showToast('Not in the demo'); };
  sendAiChat = async function () { showToast('This demo only sends the preset questions.'); };
  toggleVoiceInput = function () { showToast('Voice is off in the demo. Nothing you say is sent.'); };
  myiceAiPost = async function () { throw new Error('This demo does not send typed text.'); };
  analyzeDocument = async function () { showToast('Pick a sample file. Typed notes are not sent.'); };
  explainMed = function () { showToast('Not in the demo. Use the sample interaction check.'); };
  checkInteractions = function () { demoInteractions(); };
  sidebarSync = function () { demoOpenBackup(); };
  syncToChain = async function () { demoBackup(); };

  function paintBackupLabel() {
    const syncBtn = document.getElementById('sidebar-sync-btn');
    if (!syncBtn) return;
    syncBtn.innerHTML = '<span>☁️ Encrypted Backup (demo)</span>';
    syncBtn.setAttribute('onclick', 'demoOpenBackup()');
  }
  updateSidebarSync = function () { paintBackupLabel(); };
  paintBackupLabel();
  window.addEventListener('resize', paintFlowToggle);

  const _paramedic = maybeStartParamedicMode;
  maybeStartParamedicMode = function () {
    const h = location.hash || '';
    if (h.indexOf('demo-emergency') !== -1 || h.indexOf('demo=1') !== -1) {
      showEmergency();
      return true;
    }
    return _paramedic();
  };

  const _renderEm = renderEmergencyView;
  renderEmergencyView = function () {
    _renderEm();
    decorateEmergency();
  };

  const _show = showSection;
  showSection = function (name) {
    _show(name);
    const chatRow = document.getElementById('ai-chat-compose');
    if (chatRow) chatRow.style.display = 'none';
    const chatClear = document.getElementById('ai-chat-clear');
    if (chatClear) chatClear.style.display = 'none';
    const fileInput = document.getElementById('doc-file');
    if (fileInput && fileInput.closest('.form-group')) fileInput.closest('.form-group').style.display = 'none';
    if (name === 'doctor' && sample) {
      const en = document.getElementById('demo-doctor-en');
      if (en) en.innerHTML = englishDoctor();
    }
    if (name === 'emergency') showEmergency();
    sealDemo();
  };

  function sealDemo() {
    ['acct-overlay', 'pin-modal', 'identity-modal', 'sync-loading-overlay', 'consent-overlay',
      'settings-access-card', 'settings-audit-card', 'settings-sub-card', 'acct-header-btn',
      'med-upgrade-banner', 'lab-upgrade-banner', 'doc-upgrade-banner', 'q-upgrade-banner',
      'sj-upgrade-banner', 'ai-chat-premium-gate', 'btn-analyze-lab', 'btn-suggest-questions',
      'btn-analyze-symptoms', 'sidebar-logout-area'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.remove();
    });
    const step2 = document.getElementById('ob-step-2');
    if (step2) step2.style.display = 'none';
    document.querySelectorAll('button').forEach(function (btn) {
      const go = btn.getAttribute('onclick') || '';
      if (go.indexOf('explainMed') !== -1 || go.indexOf('analyzeLab') !== -1 || go.indexOf('analyzeSymptoms') !== -1 || go.indexOf('suggestQuestions') !== -1 || go.indexOf('eraseBlockchainRecord') !== -1 || go.indexOf('openPaymentModal') !== -1) {
        btn.style.display = 'none';
      }
    });
    const backup = document.getElementById('acct-settings-content');
    if (backup && !document.getElementById('settings-backup-out')) {
      backup.innerHTML = '<p>Encrypted Backup is a walkthrough of the original sample on this device. It does not keep a copy for other devices.</p>' +
        '<button class="btn btn-secondary" onclick="demoBackup(\'settings-backup-out\')">Run the walkthrough</button><div id="settings-backup-out"></div>';
    }
    ['nav-family', 'btn-export-json', 'btn-clear-data', 'btn-erase-record', 'healthapps-import', 'healthapps-about'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    document.querySelectorAll('.ai-read-note').forEach(function (note) {
      const prev = note.previousElementSibling;
      if (!prev || prev.id !== 'btn-interactions') note.remove();
    });
  }

  renderEmergencyCodeCard = function () {
    const mount = document.getElementById('emergency-code-card');
    if (!mount) return;
    mount.innerHTML = '<p>Demo link. The fragment stays in the browser and is not sent to a server.</p>' +
      '<p><a href="/e#demo=1">/e#demo=1</a></p>' +
      '<button class="btn btn-primary" onclick="location.hash=\'demo-emergency\';showEmergency()">Open the sample emergency card</button>';
  };

  const _init = init;
  init = function () {
    if (!ready) { window.__demoWantInit = true; return; }
    if (booted) return;
    booted = true;
    installChrome();
    _init();
  };

  function markReady() {
    ready = true;
    installChrome();
    if (sample) {
      const en = document.getElementById('demo-doctor-en');
      if (en) en.innerHTML = englishDoctor();
      const who = document.getElementById('active-profile-name');
      if (who && sample.profile) who.textContent = sample.profile.name;
    }
    if (window.__demoWantInit || document.readyState !== 'loading') {
      if (!booted) {
        booted = true;
        _init();
      }
    }
  }

  fetch('demo/sample-patient.json').then(function (res) {
    if (!res.ok) throw new Error('sample');
    return res.json();
  }).then(function (data) {
    seed(data);
    markReady();
  }).catch(function () {
    markReady();
    showToast('The fictional sample did not load.');
  });
})();

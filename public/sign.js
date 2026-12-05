var pad = null;
var currentSession = null;
var handledId = null;
var saving = false;
var submittedImage = null;

function setStatus(text, cls) {
  var el = document.getElementById('status');
  el.textContent = text;
  el.className = 'status ' + (cls || 'waiting');
  var feedback = document.getElementById('saveFeedback');
  if (feedback) { feedback.textContent = cls === 'error' ? text : ''; feedback.classList.toggle('hidden', cls !== 'error'); }
}

function showNoSession() {
  document.getElementById('noSession').classList.remove('hidden');
  document.getElementById('signView').classList.add('hidden');
  document.getElementById('successBox').classList.add('hidden');
  document.getElementById('signatureSlot').replaceChildren();
  pad = null;
  document.getElementById('btnClear').disabled = true;
  document.getElementById('btnSave').disabled = true;
}

function showSession(s) {
  submittedImage = null;
  document.getElementById('btnSkip').disabled = false;
  document.getElementById('noSession').classList.add('hidden');
  document.getElementById('successBox').classList.add('hidden');
  document.getElementById('signView').classList.remove('hidden');

  if (s.status === 'blocked') {
    pad = null;
    document.getElementById('reportPaper').replaceChildren();
    var unavailable = document.createElement('p');
    unavailable.className = 'paper';
    unavailable.textContent = 'Applied vendor entry details are unavailable. This request cannot be signed. You can skip it and send a fresh request from Business Central.';
    document.getElementById('reportPaper').appendChild(unavailable);
    document.getElementById('signatureSlot').replaceChildren();
    document.getElementById('signingDocument').textContent = s.record.documentNo;
    document.getElementById('signingPayee').textContent = s.record.vendorName || '—';
    document.getElementById('btnSave').disabled = true;
    document.getElementById('btnClear').disabled = true;
    setStatus(s.error || 'Vendor application details are unavailable.', 'error');
    return;
  }

  var paper = renderReport(document.getElementById('reportPaper'), s.record);
  var canvas = paper.querySelector('.sig-canvas');
  document.getElementById('signatureSlot').replaceChildren(paper.querySelector('.sign-row'));
  document.getElementById('signatureSlot').classList.remove('capture-locked');
  document.getElementById('signingDocument').textContent = s.record.documentNo;
  document.getElementById('signingPayee').textContent = s.record.vendorName || s.record.customerName || '—';
  pad = new SignaturePad(canvas, {
    lineWidth: 2.5,
    onStrokeEnd: function (points) { postStroke(points); }
  });
  pad.resize();
  window.addEventListener('resize', function () { if (pad) pad.resize(); });
  document.getElementById('btnClear').disabled = false;
  document.getElementById('btnSave').disabled = false;
}

function canvasRect() {
  var canvas = document.querySelector('.sig-canvas');
  return canvas.getBoundingClientRect();
}

function normalize(points) {
  var rect = canvasRect();
  return points.map(function (p) {
    return { x: (p.x / rect.width).toFixed(4), y: (p.y / rect.height).toFixed(4) };
  });
}

async function postStroke(points) {
  if (!currentSession) return;
  try {
    await stationFetch(apiUrl('/api/session/stroke'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ points: normalize(points) })
    });
  } catch (e) {}
}

function initPad() {
  var skipDialog = document.getElementById('skipDialog');
  document.getElementById('btnSkip').addEventListener('click', function () {
    if (!saving && currentSession) skipDialog.showModal();
  });
  document.getElementById('btnCancelSkip').addEventListener('click', function () { skipDialog.close(); });
  document.getElementById('btnConfirmSkip').addEventListener('click', async function () {
    if (saving || !currentSession) return;
    saving = true;
    this.disabled = true;
    document.getElementById('btnSave').disabled = true;
    document.getElementById('btnClear').disabled = true;
    document.getElementById('btnSkip').disabled = true;
    skipDialog.close();
    setStatus('Skipping request…', 'saving');
    try {
      var response = await stationFetch(apiUrl('/api/session/skip'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: currentSession.id })
      });
      var result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to skip this request.');
      currentSession = null;
      handledId = null;
      submittedImage = null;
      showNoSession();
      setStatus('Request closed. Waiting for the next document…', 'waiting');
    } catch (error) {
      setStatus('Skip failed: ' + error.message, 'error');
      document.getElementById('btnSave').disabled = currentSession && currentSession.status === 'blocked';
      document.getElementById('btnClear').disabled = !!submittedImage || (currentSession && currentSession.status === 'blocked');
    } finally {
      saving = false;
      this.disabled = false;
      document.getElementById('btnSkip').disabled = false;
    }
  });

  document.getElementById('btnClear').addEventListener('click', function () {
    if (pad && !saving && !submittedImage) pad.clear();
  });

  document.getElementById('btnSave').addEventListener('click', async function () {
    if (saving || !currentSession || !pad) return;
    if (pad.isEmpty()) {
      setStatus('Please sign before saving.', 'waiting');
      return;
    }
    saving = true;
    submittedImage = submittedImage || pad.dataUrl();
    document.getElementById('signatureSlot').classList.add('capture-locked');
    document.getElementById('btnSave').disabled = true;
    document.getElementById('btnClear').disabled = true;
    document.getElementById('btnSkip').disabled = true;
    setStatus('Saving signature…', 'saving');
    try {
      var res = await stationFetch(apiUrl('/api/session/save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64: submittedImage, sessionId: currentSession.id })
      });
      if (!res.ok) {
        var err = await res.json();
        setStatus('Save failed: ' + (err.error || res.status), 'error');
        saving = false;
        document.getElementById('btnSave').disabled = false;
        document.getElementById('btnClear').disabled = true;
        document.getElementById('btnSkip').disabled = false;
        return;
      }
      var data = await res.json();
      if (!data.pdfUploaded) throw new Error(data.pdfError || 'The signed PDF could not be saved. Keep your signature and retry.');
      document.getElementById('signView').classList.add('hidden');
      document.getElementById('successBox').classList.remove('hidden');
      document.getElementById('sDoc').textContent = currentSession.record.documentNo;
      var pdfEl = document.getElementById('sPdf');
      if (pdfEl) {
        pdfEl.textContent = data.pdfUploaded
          ? 'PDF attached: ' + data.fileName
          : 'Signature saved (PDF upload failed' + (data.pdfError ? ': ' + data.pdfError : '') + ')';
      }
      setStatus('Signed', 'signed');
      saving = false;
      setTimeout(function () {
        currentSession = null;
        handledId = null;
        showNoSession();
        setStatus('Waiting for a signature request…', 'waiting');
      }, 5000);
    } catch (e) {
      setStatus('Save failed: ' + e.message, 'error');
      saving = false;
      document.getElementById('btnSave').disabled = false;
      document.getElementById('btnClear').disabled = true;
      document.getElementById('btnSkip').disabled = false;
    }
  });
}

async function poll() {
  if (saving || document.getElementById('successBox').classList.contains('hidden') === false) return;
  try {
    var res = await stationFetch(apiUrl('/api/session/current'));
    if (res.status === 401 || res.status === 404) {
      if (currentSession) { currentSession = null; handledId = null; showNoSession(); }
      setStatus('Station ' + (STATION || '') + ': Ready & waiting for document…', 'waiting');
      return;
    }
    if (!res.ok) {
      var problem = await res.json().catch(function () { return {}; });
      setStatus(problem.error || 'Unable to load the signing document. Please retry.', 'error');
      return;
    }
    var s = await res.json().catch(function () { return null; });
    if (!s) {
      setStatus('Station ' + (STATION || '') + ': Ready & waiting for document…', 'waiting');
      return;
    }
    if (s.id !== handledId) {
      handledId = s.id;
      currentSession = s;
      if (s.status === 'signed') {
        showNoSession();
        setStatus('Done', 'signed');
      } else {
        showSession(s);
        if (s.status !== 'blocked') setStatus(s.status === 'saving' ? 'Saving…' : 'Please sign with the pen', s.status === 'saving' ? 'saving' : 'ready');
      }
    }
  } catch (e) {
    setStatus('Station ' + (STATION || '') + ': Ready & waiting for document…', 'waiting');
  }
}

initPad();
(function () {
  var tag = document.getElementById('stationTag');
  if (tag) {
    var txt = tag.querySelector('.chip-text');
    if (txt) txt.textContent = 'STATION ' + (STATION || '');
    else tag.textContent = 'STATION ' + (STATION || '');
  }
})();
if (STATION) {
  poll();
  setInterval(poll, 1000);
} else {
  setStatus('Invalid URL: missing station. Use /s/<STATION>.', 'error');
}

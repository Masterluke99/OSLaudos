
const LEGACY_KEY = 'acquatec_clientes_v1';
let clients = [], measurements = [], mapping = [], generated = 0, measurementsPendingSave = false;
let clientReportRows = [], clientReportAliases = [], clientReportMapping = [];
async function saveClients() {
    const response = await fetch('/api/clients', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clients) });
    if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error(detail.error || 'Não foi possível salvar os clientes no banco SQLite.'); }
    updateMetrics(); renderClients();
}
async function initializeApp() {
    try {
        const response = await fetch('/api/clients');
        if (!response.ok) throw new Error('Servidor local indisponível.');
        clients = await response.json();
        // Migração única: importa os clientes antigos do localStorage somente se o SQLite estiver vazio.
        if (clients.length === 0) {
            let legacy = [];
            try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]'); } catch { }
            if (Array.isArray(legacy) && legacy.length) {
                clients = legacy;
                await saveClients();
            }
        }
        await loadPersistedMeasurements(false);
        updateMetrics();
        renderClients();
        updateCertificateStatus();
    } catch (error) {
        msg('clientStatus', 'Não foi possível conectar ao banco local. Inicie o servidor pelo iniciar_linux.sh ou iniciar_windows.bat. ' + error.message, 'err');
        document.getElementById('clientsBody').innerHTML = '<tr><td colspan="6" class="empty">Banco de dados indisponível. Inicie o servidor local.</td></tr>';
    }
}


function updateMetrics() {
    document.getElementById('mClientes').textContent = clients.length;
    document.getElementById('mMedicoes').textContent = measurements.length; document.getElementById('mLaudos').textContent = generated
}
function go(p) {
    document.querySelectorAll('.view').forEach(x => x.classList.remove('active'));
    document.getElementById('page-' + p).classList.add('active'); document.querySelectorAll('.nav button').forEach(x => x.classList.toggle('active', x.dataset.page === p));
    document.getElementById('breadcrumb').textContent = ({ inicio: 'Visão geral', clientes: 'Clientes', laudos: 'Gerador de laudos', 'registro-mensal': 'Registro mensal', contratos: 'Contratos', dados: 'Dados e backup', certificado: 'Certificado digital' })[p]
}
document.querySelectorAll('.nav button').forEach(b => b.onclick = () => {
    go(b.dataset.page);
    if (b.dataset.page === 'certificado') {
        openCertificateFolder();
        updateCertificateStatus();
    }
});

async function openCertificateFolder() {
    try {
        const response = await fetch('/api/open-certificate-folder', { method: 'POST' });
        const detail = await response.json().catch(() => ({}));
        if (!response.ok) throw Error(detail.error || 'Não foi possível abrir a pasta do certificado.');
        msg('certificateFolderStatus', 'Pasta do certificado aberta no Explorador de Arquivos.');
    } catch (error) {
        msg('certificateFolderStatus', error.message, 'err');
    }
}

async function updateCertificateStatus() {
    try {
        const response = await fetch('/api/certificate-status');
        const detail = await response.json();
        if (!response.ok) throw Error(detail.error || 'Não foi possível verificar o certificado.');
        const status = document.getElementById('certificateStatus');
        if (detail.pfx && detail.config) {
            status.textContent = 'Certificado e configuração encontrados.';
        } else if (detail.pfx) {
            status.textContent = 'Certificado encontrado; falta criar config.json.';
        } else {
            status.textContent = 'Certificado ainda não configurado.';
        }
    } catch (error) {
        document.getElementById('certificateStatus').textContent = error.message;
    }
}

async function verifySignedPdf() {
    try {
        const input = document.getElementById('verifyPdfFile');
        if (!input.files.length) throw Error('Selecione um PDF para validar.');
        const bytes = new Uint8Array(await input.files[0].arrayBuffer());
        let binary = '';
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        msg('certificateVerifyStatus', 'Validando assinatura digital...');
        const response = await fetch('/api/verify-pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pdf: btoa(binary) })
        });
        const detail = await response.json().catch(() => ({}));
        if (!response.ok) throw Error(detail.error || 'Não foi possível validar o PDF.');
        if (!detail.signed) {
            msg('certificateVerifyStatus', `PDF sem assinatura digital. SHA-256: ${detail.sha256}`, 'err');
            return;
        }
        if (detail.valid && detail.trusted) {
            msg('certificateVerifyStatus', `Assinatura válida, íntegra e confiável. SHA-256: ${detail.sha256}`);
        } else if (detail.valid) {
            msg('certificateVerifyStatus', `Assinatura íntegra, mas a confiança da cadeia não pôde ser confirmada. SHA-256: ${detail.sha256}`, 'err');
        } else {
            msg('certificateVerifyStatus', `Assinatura inválida ou documento alterado. SHA-256: ${detail.sha256}`, 'err');
        }
    } catch (error) {
        msg('certificateVerifyStatus', error.message, 'err');
    }
}

async function signUploadedPdf() {
    try {
        const input = document.getElementById('signPdfFile');
        const file = input.files[0];
        if (!file) throw Error('Selecione um PDF para assinar.');
        if (!file.name.toLowerCase().endsWith('.pdf')) throw Error('Selecione um arquivo com extensão PDF.');
        if (file.size > 35 * 1024 * 1024) throw Error('O PDF excede o limite de 35 MB.');

        msg('signPdfStatus', 'Assinando documento com o certificado digital...');
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        const response = await fetch('/api/sign-pdfs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ documents: [{ filename: file.name, pdf: btoa(binary) }] })
        });
        const detail = await response.json().catch(() => ({}));
        if (!response.ok) throw Error(detail.error || 'Não foi possível assinar o PDF.');
        if (!detail.documents || detail.documents.length !== 1 || !detail.documents[0].pdf) {
            throw Error('O servidor não retornou o PDF assinado.');
        }

        const signedBinary = atob(detail.documents[0].pdf);
        const signedBytes = new Uint8Array(signedBinary.length);
        for (let index = 0; index < signedBinary.length; index++) {
            signedBytes[index] = signedBinary.charCodeAt(index);
        }
        const blob = new Blob([signedBytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${file.name.slice(0, -4)}_assinado.pdf`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        msg('signPdfStatus', `PDF assinado e baixado: ${link.download}`);
    } catch (error) {
        msg('signPdfStatus', error.message, 'err');
    }
}
document.getElementById('clock').textContent = new Date().toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'long', year: 'numeric' });
function msg(id, text, type = 'ok') { let e = document.getElementById(id); e.className = 'statusbox ' + type; e.textContent = text }
function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim() }
function parseCSV(text) {
    let rows = [], row = [], field = '', quoted = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
        let c = text[i], n = text[i + 1];
        if (c === '"' && quoted && n === '"') { field += '"'; i++ } else if (c === '"') { quoted = !quoted } else if ((c === ',' || c === ';' || c === '\t') && !quoted) { row.push(field.trim()); field = '' }
        else if ((c === '\n' || c === '\r') && !quoted) { if (c === '\r' && n === '\n') i++; row.push(field.trim()); if (row.some(x => x !== '')) rows.push(row); row = []; field = '' } else field += c
    }
    row.push(field.trim()); if (row.some(x => x !== '')) rows.push(row); if (!rows.length) return [];
    const headers = rows.shift().map(x => x.trim());
    return rows.map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] || '').trim()])));
}
function val(o, ...keys) { for (let k of keys) { let found = Object.keys(o || {}).find(x => norm(x) === norm(k)); if (found !== undefined) return o[found] } return '' }
function fromRow(r) { return { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()), Cliente: val(r, 'Nome', 'Razao Social', 'Razão Social', 'Cliente'), CNPJ: val(r, 'CNPJ'), Endereco: val(r, 'Endereco', 'Endereço'), Responsavel_Tecnico: val(r, 'Responsavel_Tecnico', 'Responsável Técnico'), Representante_Nome: val(r, 'Representante_Nome', 'Representante', 'Representante Legal'), Representante_CPF: val(r, 'Representante_CPF', 'CPF Representante', 'CPF') } }
document.getElementById('clientForm').onsubmit = async e => {
    e.preventDefault();
    const id = document.getElementById('editId').value;
    const c = {
        id: id || String(Date.now()),
        Cliente: cCliente.value.trim(),
        CNPJ: cCNPJ.value.trim(),
        Endereco: cEndereco.value.trim(),
        Responsavel_Tecnico: cRT.value.trim(),
        Representante_Nome: cRepresentante.value.trim(),
        Representante_CPF: cRepresentanteCPF.value.trim()
    };
    const previous = [...clients];
    const i = clients.findIndex(x => x.id === id);
    if (i >= 0) clients[i] = c;
    else clients.push(c);

    try {
        await saveClients();
        resetClient();
        msg('clientStatus', 'Cliente salvo com sucesso no SQLite.');
    } catch (err) {
        clients = previous;
        updateMetrics();
        renderClients();
        msg('clientStatus', err.message, 'err');
    }
};
function resetClient() { document.getElementById('clientForm').reset(); document.getElementById('editId').value = ''; document.getElementById('formTitle').textContent = 'Cadastrar cliente' }
function renderClients() { let q = norm(document.getElementById('filterClients').value), list = clients.filter(c => norm(c.Cliente).includes(q) || norm(c.Endereco).includes(q)); document.getElementById('clientCount').textContent = clients.length + ' registros'; let b = document.getElementById('clientsBody'); b.innerHTML = ''; if (!list.length) { b.innerHTML = '<tr><td colspan="6" class="empty">Nenhum cliente encontrado.</td></tr>'; if (typeof renderContractClients === 'function') renderContractClients(); return } list.forEach(c => { let tr = document.createElement('tr'); tr.innerHTML = `<td><b>${esc(c.Cliente)}</b></td><td>${esc(c.CNPJ || '—')}</td><td>${esc(c.Endereco || '—')}</td><td>${esc(c.Responsavel_Tecnico || '—')}</td><td>${esc(c.Representante_Nome || '—')}<br><span class="muted">${esc(c.Representante_CPF || 'CPF não informado')}</span></td><td><button class="btn" onclick="editClient('${c.id}')">Editar</button> <button class="btn danger" onclick="deleteClient('${c.id}')">Excluir</button></td>`; b.appendChild(tr) }); if (typeof renderContractClients === 'function') renderContractClients() }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }
function editClient(id) { let c = clients.find(x => x.id === id); if (!c) return; editId.value = c.id; cCliente.value = c.Cliente; cCNPJ.value = c.CNPJ || ''; cEndereco.value = c.Endereco; cRT.value = c.Responsavel_Tecnico; cRepresentante.value = c.Representante_Nome || ''; cRepresentanteCPF.value = c.Representante_CPF || ''; formTitle.textContent = 'Editar cliente'; window.scrollTo({ top: 0, behavior: 'smooth' }) }
async function deleteClient(id) { if (confirm('Excluir este cliente do cadastro local?')) { const previous = [...clients]; clients = clients.filter(x => x.id !== id); try { await saveClients(); msg('clientStatus', 'Cliente excluído.') } catch (err) { clients = previous; msg('clientStatus', err.message, 'err') } } }
document.getElementById('clientCsv').onchange = async e => { let f = e.target.files[0]; if (!f) return; try { let rows = parseCSV(await f.text()); let imported = rows.map(fromRow).filter(x => x.Cliente); for (let c of imported) { let old = clients.find(x => norm(x.Cliente) === norm(c.Cliente)); if (old) Object.assign(old, c, { id: old.id, Representante_Nome: c.Representante_Nome || old.Representante_Nome || '', Representante_CPF: c.Representante_CPF || old.Representante_CPF || '' }); else clients.push(c) } await saveClients(); msg('clientStatus', imported.length + ' clientes importados/atualizados.') } catch (err) { msg('clientStatus', 'Erro ao ler CSV: ' + err.message, 'err') } e.target.value = '' };
async function loadPersistedMeasurements(showMessage = true) {
    try {
        const response = await fetch('/api/measurements');
        if (!response.ok) throw new Error('Não foi possível carregar as medições persistidas.');
        const persisted = await response.json();
        measurements = persisted;
        mapping = measurements.map(row => row._cliente_id || bestMatch(val(row, 'Cliente')));
        measurementsPendingSave = false;
        updateSaveMeasurementsButton();
        updateMetrics();
        if (showMessage && persisted.length) {
            buildMapping();
            document.getElementById('mappingPanel').style.display = 'block';
            document.getElementById('rowsCount').textContent = persisted.length + ' linhas';
            msg('importStatus', persisted.length + ' medições carregadas do SQLite.');
        } else if (showMessage) {
            msg('importStatus', 'Ainda não há medições salvas no SQLite.', 'err');
        }
    } catch (err) {
        msg('importStatus', err.message, 'err');
    }
}
document.getElementById('loadPersisted').onclick = () => loadPersistedMeasurements(true);
document.getElementById('prepare').onclick = async () => {
    let mf = document.getElementById('medicoesFile').files[0];
    measurementsPendingSave = false;
    updateSaveMeasurementsButton();
    try {
        if (!clients.length) throw Error('Cadastre os clientes antes de continuar.');
        if (!mf) throw Error('Selecione o CSV das medições semanais.');
        measurements = parseCSV(await mf.text()); if (!measurements.length) throw Error('O arquivo de medições está vazio ou não foi reconhecido.');
        const periodInput = document.getElementById('measurementPeriod');
        if (!periodInput.value) {
            const rawDate = val(measurements[0], 'Carimbo de data/hora', 'Data/Hora', 'Data', 'Data_Coleta');
            const match = rawDate.match(/^(\d{4})-(\d{2})/);
            if (match) periodInput.value = match[1] + '-' + match[2];
        }
        buildMapping(); measurementsPendingSave = true; updateSaveMeasurementsButton(); msg('importStatus', `${measurements.length} medições carregadas. Confira os vínculos abaixo.`); document.getElementById('mappingPanel').style.display = 'block'; document.getElementById('rowsCount').textContent = measurements.length + ' linhas'; updateMetrics();
    } catch (err) { msg('importStatus', err.message, 'err') }
};
function updateSaveMeasurementsButton() {
    const button = document.getElementById('saveMeasurements');
    button.disabled = !measurementsPendingSave || !measurements.length || mapping.some(id => !id);
}
async function saveMeasurements() {
    if (!measurementsPendingSave) throw Error('Importe um novo CSV antes de salvar as medições.');
    if (!measurements.length) throw Error('Não há medições para salvar.');
    if (mapping.some(id => !id)) throw Error('Há linhas sem cliente vinculado.');
    const period = document.getElementById('measurementPeriod').value;
    const rows = measurements.map((row, index) => ({
        id: row._measurement_id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + index)),
        cliente_id: mapping[index],
        row
    }));
    const csvFile = document.getElementById('medicoesFile').files[0];
    const fileHash = csvFile ? await hashText(await csvFile.text()) : '';
    const response = await fetch('/api/measurements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            rows,
            period,
            filename: csvFile ? csvFile.name : '',
            lot_id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
            file_hash: fileHash
        })
    });
    const detail = await response.json().catch(() => null);
    if (!response.ok) {
        const message = detail && detail.error
            ? detail.error
            : `O servidor recusou a gravação (HTTP ${response.status}). Encerre e reinicie o servidor local.`;
        throw new Error(message);
    }
    measurementsPendingSave = false;
    updateSaveMeasurementsButton();
    await loadPersistedMeasurements(false);
    return detail.count;
}
document.getElementById('saveMeasurements').onclick = async () => {
    try {
        const count = await saveMeasurements();
        msg('importStatus', count + ' medições salvas no SQLite.');
    } catch (err) {
        msg('importStatus', err.message, 'err');
    }
};
function bestMatch(name) { let n = norm(name); let exact = clients.find(c => norm(c.Cliente) === n); if (exact) return exact.id; let partial = clients.find(c => n && (n.includes(norm(c.Cliente)) || norm(c.Cliente).includes(n))); return partial ? partial.id : '' }
function buildMapping() {
    mapping = measurements.map(row => bestMatch(val(row, 'Cliente')));
    const body = document.getElementById('mappingBody');
    body.innerHTML = '';
    measurements.forEach((row, index) => {
        const tr = document.createElement('tr');
        const options = '<option value="">— Selecione o cliente —</option>' + clients.map(client =>
            `<option value="${esc(client.id)}" ${mapping[index] === client.id ? 'selected' : ''}>${esc(client.Cliente)}${client.Endereco ? ' · ' + esc(client.Endereco) : ''}</option>`
        ).join('');
        tr.innerHTML = `<td>${index + 1}</td><td><b>${esc(val(row, 'Cliente') || 'Não informado')}</b></td><td><select data-index="${index}">${options}</select></td><td><button class="btn primary" type="button" onclick="generateAndSignLaudo(${index})">Gerar e assinar PDF</button><div id="laudoStatus${index}" class="statusbox"></div></td>`;
        body.appendChild(tr);
    });
    body.querySelectorAll('select').forEach(select => select.onchange = () => {
        const index = Number(select.dataset.index);
        mapping[index] = select.value;
        const status = document.getElementById(`laudoStatus${index}`);
        status.className = 'statusbox';
        status.textContent = '';
        updateSaveMeasurementsButton();
    });
    updateSaveMeasurementsButton();
}
function parseNum(v) { return parseFloat(String(v ?? '').replace(',', '.')) }
function diagnose(v, min, max) { let n = parseNum(v); if (!String(v ?? '').trim() || Number.isNaN(n)) return 'Não informado'; return n >= min && n <= max ? 'Conforme' : 'Fora do Padrão' }
function dateInfo(row) { let raw = val(row, 'Carimbo de data/hora', 'Data/Hora', 'Data'); let d = new Date(); if (raw) { let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/); if (m) d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)); else { let p = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/); if (p) d = new Date(+p[3], +p[2] - 1, +p[1]) } } let next = new Date(d); next.setDate(next.getDate() + 30); let fmt = x => x.toLocaleDateString('pt-BR'); return { date: fmt(d), next: fmt(next) } }
function createLaudoPdf(row, index, logoBase64) {
    const client = clients.find(item => item.id === mapping[index]);
    if (!client) throw Error('Vincule esta medição a um cliente antes de gerar o laudo.');
    const d = dateInfo(row);
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'letter' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(14);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);
    doc.addImage(logoBase64, 'PNG', 146, 6, 55, 36);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);

    doc.text('RELATÓRIO E MONITORAMENTO', 105, 19, { align: 'center' });
    doc.text('CONTROLE DE QUALIDADE', 105, 26, { align: 'center' });
    doc.setFontSize(10);
    doc.setTextColor(51, 51, 51);
    const line = (label, value, y, lx = 15, vx = 45) => {
        doc.setFont('helvetica', 'bold');
        doc.text(label, lx, y);
        doc.setFont('helvetica', 'normal');
        doc.text(String(value || 'Não informado'), vx, y, { maxWidth: 155 });
    };
    line('Cliente:', client.Cliente, 34, 15, 30);
    line('Endereço:', client.Endereco, 40, 15, 34);
    line('CNPJ:', client.CNPJ, 46, 15, 27);
    line('Local da Coleta:', val(row, 'Local_Coleta', 'Local de Coleta') || 'Piscina Adulto', 52, 15, 44);
    line('Data da Coleta:', d.date, 58, 15, 42);
    line('Responsável Técnico:', client.Responsavel_Tecnico || 'Não informado', 64, 15, 53);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);
    doc.text('RESULTADOS DA ANÁLISE', 15, 82);
    doc.setFillColor(0, 131, 163);
    doc.rect(15, 86, 185, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.text('Parâmetro', 18, 91.5);
    doc.text('Resultados', 70, 91.5);
    doc.text('Valor de Referência', 115, 91.5);
    doc.text('Diagnóstico', 165, 91.5);
    const chlorine = val(row, 'Cloro Livre');
    const ph = val(row, 'PH', 'pH');
    const alk = val(row, 'Alcalinidade');
    const hard = val(row, 'Dureza Total', 'Dureza Cálcica');
    const temp = val(row, 'Temperatura');
    const visual = val(row, 'Aspecto Visual');
    const params = [
        { n: 'Cloro Livre', v: chlorine, ref: '1.0 – 3.0', diag: diagnose(chlorine, 1, 3) },
        { n: 'PH', v: ph, ref: '7.4 – 7.8', diag: diagnose(ph, 7.4, 7.8) },
        { n: 'Alcalinidade', v: alk, ref: '80 - 120', diag: diagnose(alk, 80, 120) },
        { n: 'Dureza Cálcica', v: hard, ref: '200 - 400', diag: diagnose(hard, 200, 400) },
        { n: 'Temperatura', v: temp, ref: '26 - 32', diag: temp ? diagnose(temp, 26, 32) : 'Não informado' },
        { n: 'Aspecto Visual', v: visual, ref: 'límpida', diag: visual ? (norm(visual).includes('limp') ? 'Conforme' : 'Verificar') : 'Não informado' }
    ];
    let y = 94;
    doc.setFont('helvetica', 'normal');
    params.forEach(parameter => {
        doc.setTextColor(51, 51, 51);
        doc.text(parameter.n, 18, y + 5);
        doc.text(String(parameter.v || 'Não informado'), 70, y + 5);
        doc.text(parameter.ref, 115, y + 5);
        doc.setFontSize(8.5);
        doc.text(parameter.diag, 165, y + 5);
        doc.setFontSize(10);
        doc.setDrawColor(224, 224, 224);
        doc.line(15, y + 8, 200, y + 8);
        y += 8;
    });
    y += 13;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);
    doc.text('AVALIAÇÃO TÉCNICA', 15, y);
    y += 6;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 51, 51);
    const note = val(row, 'Avaliação Técnica', 'Observações', 'Observacao');
    const allOk = params.every(parameter => parameter.diag === 'Conforme');
    const defaultText = allOk
        ? 'A água analisada apresentou parâmetros dentro das faixas recomendadas para utilização recreativa, não sendo observadas irregularidades que comprometam a segurança ou o conforto dos usuários.'
        : '. Foram identificados parâmetros que requerem avaliação. Consulte os resultados apresentados e registre as medidas corretivas pertinentes.';
    const split = doc.splitTextToSize((note ? note + ' ' : '') + defaultText, 185);
    doc.text(split, 15, y);
    y += split.length * 5 + 7;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);
    doc.text('STATUS DA ÁGUA', 15, y);
    y += 6;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 51, 51);
    doc.text(allOk
        ? 'Piscina dentro dos padrões avaliados.'
        : 'Existem parâmetros não conformes ou não informados. Avaliação complementar necessária.', 15, y, { maxWidth: 185 });
    y += 9;
    doc.setFont('helvetica', 'bold');
    doc.text('Data da próxima análise: ' + d.next, 15, y);
    doc.setFontSize(10);
    doc.setTextColor(0, 131, 163);
    doc.text('________________ Acqua TEC Análises ________________', 108, 245, { align: 'center' });
    const safe = (client.Cliente || 'Cliente_' + (index + 1))
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_');
    return { filename: `Laudo_${safe}.pdf`, pdf: doc.output('arraybuffer') };
}
async function generateAndSignLaudo(index) {
    const statusId = `laudoStatus${index}`;
    try {
        if (!window.jspdf || !window.jspdf.jsPDF) {
            throw Error('A biblioteca de PDF não carregou. Verifique a conexão e recarregue a página.');
        }
        if (!measurements[index]) throw Error('A medição selecionada não está mais disponível.');
        if (!mapping[index]) throw Error('Vincule esta medição a um cliente antes de gerar o laudo.');

        msg(statusId, 'Gerando e assinando o laudo...');
        const logoBase64 = await obterLogoBase64();
        const item = createLaudoPdf(measurements[index], index, logoBase64);
        const bytes = new Uint8Array(item.pdf);
        let binary = '';
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        const response = await fetch('/api/sign-pdfs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ documents: [{ filename: item.filename, pdf: btoa(binary) }] })
        });
        const detail = await response.json().catch(() => ({}));
        if (!response.ok) throw Error(detail.error || 'Não foi possível assinar o laudo.');
        if (!detail.documents || detail.documents.length !== 1 || !detail.documents[0].pdf) {
            throw Error('O servidor não retornou o laudo assinado.');
        }

        const signedBinary = atob(detail.documents[0].pdf);
        const signedBytes = new Uint8Array(signedBinary.length);
        for (let byteIndex = 0; byteIndex < signedBinary.length; byteIndex++) {
            signedBytes[byteIndex] = signedBinary.charCodeAt(byteIndex);
        }
        const url = URL.createObjectURL(new Blob([signedBytes], { type: 'application/pdf' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = item.filename.replace(/\.pdf$/i, '_assinado.pdf');
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        generated++;
        updateMetrics();
        msg(statusId, `Laudo assinado e baixado: ${link.download}`);
    } catch (error) {
        msg(statusId, error.message, 'err');
    }
}
document.getElementById('generate').onclick = async () => {
    let status = document.getElementById('generateStatus');
    try {
        if (!window.jspdf || !window.JSZip) throw Error('As bibliotecas de PDF/ZIP não carregaram. Verifique a conexão com a internet e recarregue a página.');
        if (!measurements.length) throw Error('Importe as medições antes de gerar.');
        if (mapping.some(x => !x)) throw Error('Há linhas sem cliente vinculado. Confira todas as associações.');
        if (!confirm(`Gerar ${measurements.length} laudo(s) em PDF e baixar um pacote ZIP?`)) return;
        msg('generateStatus', 'Gerando documentos. Aguarde...');
        const { jsPDF } = window.jspdf, zip = new JSZip();
        const logoBase64 = await obterLogoBase64();
        const pdfDocuments = measurements.map((row, index) => createLaudoPdf(row, index, logoBase64));
        if (document.getElementById('signGeneratedPdfs').checked) {
            msg('generateStatus', 'Assinando documentos com o certificado digital...');
            const documents = pdfDocuments.map(item => {
                const bytes = new Uint8Array(item.pdf);
                let binary = '';
                const chunkSize = 0x8000;
                for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
                }
                return { filename: item.filename, pdf: btoa(binary) };
            });
            const response = await fetch('/api/sign-pdfs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ documents })
            });
            const detail = await response.json().catch(() => ({}));
            if (!response.ok) throw Error(detail.error || 'Não foi possível assinar os PDFs.');
            const validationLines = ['VALIDAÇÃO DAS ASSINATURAS DIGITAIS', ''];
            for (const item of detail.documents) {
                const binary = atob(item.pdf);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                zip.file(item.filename, bytes);
                validationLines.push(item.filename);
                validationLines.push(`Identificador: ${item.identifier}`);
                validationLines.push(`SHA-256 do documento original: ${item.source_sha256}`);
                validationLines.push(`SHA-256 do PDF assinado: ${item.sha256}`);
                validationLines.push('');
            }
            zip.file('Validacao_Assinaturas.txt', validationLines.join('\n'));
        } else {
            for (const item of pdfDocuments) zip.file(item.filename, item.pdf);
        }
        const blob = await zip.generateAsync({ type: 'blob' }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'Pacote_Laudos_Acqua_TEC.zip'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 3000);
        generated += measurements.length; updateMetrics();
        let hist = JSON.parse(localStorage.getItem('acquatec_history') || '[]');
        hist.unshift({ date: new Date().toLocaleString('pt-BR'), count: measurements.length });
        localStorage.setItem('acquatec_history', JSON.stringify(hist));
        renderHistory(); msg('generateStatus', 'Pacote ZIP gerado e baixado com ' + measurements.length + ' laudo(s).');
    } catch (e) { msg('generateStatus', e.message, 'err') }
};
function renderHistory() {
    let h = JSON.parse(localStorage.getItem('acquatec_history') || '[]'); document.getElementById('history').innerHTML = h.length ? h.map(x => `<div style="padding:9px 0;border-bottom:1px solid #edf1f1;font-size:12px"><b>${x.count} laudo(s)</b> <span class="muted">· ${x.date}</span></div>`).join('') : 'Nenhum pacote gerado nesta sessão.'
}

function reportDate(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
    if (typeof value === 'number' && Number.isFinite(value) && value > 1 && value < 100000) {
        const serial = new Date((value - 25569) * 86400 * 1000);
        if (!Number.isNaN(serial.getTime())) return serial;
    }
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    if (/^\d{4,5}(?:[.,]\d+)?$/.test(raw)) {
        const serial = Number(raw.replace(',', '.'));
        if (serial > 20000 && serial < 100000) {
            const excelDate = new Date((serial - 25569) * 86400 * 1000);
            if (!Number.isNaN(excelDate.getTime())) return excelDate;
        }
    }

    let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) return new Date(+match[1], +match[2] - 1, +match[3], +(match[4] || 0), +(match[5] || 0), +(match[6] || 0));

    match = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[, ]?[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
        let first = +match[1], second = +match[2];
        let day, month;
        if (first > 12) { day = first; month = second; }
        else if (second > 12) { day = second; month = first; }
        else { day = first; month = second; }
        if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
            return new Date(+match[3], month - 1, day, +(match[4] || 0), +(match[5] || 0), +(match[6] || 0));
        }
    }

    match = raw.match(/^(\d{1,2})\s+de\s+(janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+de\s+(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/i);
    if (match) {
        const months = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
        const monthName = norm(match[2]).replace(/^marco$/, 'marco');
        const monthIndex = months.findIndex(name => norm(name) === monthName);
        if (monthIndex >= 0) {
            return new Date(+match[3], monthIndex, +match[1], +(match[4] || 0), +(match[5] || 0), +(match[6] || 0));
        }
    }
    return null;
}
function reportNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    let raw = String(value ?? '').trim();
    if (!raw) return null;
    raw = raw.replace(/^(-?\d{1,2})\s+(\d)$/, '$1.$2').replace(/\s/g, '').replace(',', '.');
    const number = Number(raw);
    return Number.isFinite(number) ? number : null;
}
function reportValue(row, ...keys) {
    return val(row, ...keys);
}
function reportSafeName(value) {
    return String(value || 'Cliente').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Cliente';
}
function reportPeriodFromDate(date) {
    return date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` : '';
}
function reportNumberText(value) {
    return value === null ? '—' : value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function reportDisplayNumber(value) {
    const number = reportNumber(value);
    return number === null ? String(value ?? '—') : number.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}
function reportSummaries(rows) {
    const average = (...keys) => {
        const values = rows.map(row => reportNumber(reportValue(row, ...keys))).filter(value => value !== null);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    return {
        count: rows.length,
        chlorine: average('Cloro Livre'),
        ph: average('PH', 'pH'),
        alkalinity: average('Alcalinidade'),
        zeroChlorine: rows.filter(row => reportNumber(reportValue(row, 'Cloro Livre')) === 0).length
    };
}
function suggestedReportClient(name) {
    const directMatch = bestMatch(name);
    if (directMatch) return directMatch;
    const ignored = new Set(['condominio', 'residencial', 'edificio', 'edifício', 'piscina', 'grande', 'pequena', 'media', 'média', 'adulto', 'infantil']);
    const tokens = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .split(/[^a-z0-9]+/).filter(token => token.length > 2 && !ignored.has(token));
    if (!tokens.length) return '';
    const scored = clients.map(client => {
        const clientTokens = new Set(String(client.Cliente).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length > 2 && !ignored.has(token)));
        return { id: client.id, score: tokens.filter(token => clientTokens.has(token)).length };
    }).sort((a, b) => b.score - a.score);
    return scored.length && scored[0].score > 0 && (!scored[1] || scored[0].score > scored[1].score) ? scored[0].id : '';
}
function updateClientReportButton() {
    document.getElementById('generateClientReports').disabled =
        !clientReportRows.length || !clientReportAliases.length || clientReportMapping.some(id => !id);
}
function buildClientReportMappings() {
    const body = document.getElementById('clientReportMappingBody');
    body.innerHTML = '';
    clientReportAliases.forEach((alias, index) => {
        const options = '<option value="">— Selecione o cliente —</option>' + clients.map(client =>
            `<option value="${esc(client.id)}" ${clientReportMapping[index] === client.id ? 'selected' : ''}>${esc(client.Cliente)}</option>`
        ).join('');
        const row = document.createElement('tr');
        row.innerHTML = `<td><b>${esc(alias.name)}</b></td><td>${alias.count}</td><td><select data-index="${index}">${options}</select></td>`;
        body.appendChild(row);
    });
    body.querySelectorAll('select').forEach(select => select.onchange = () => {
        clientReportMapping[Number(select.dataset.index)] = select.value;
        updateClientReportButton();
    });
    document.getElementById('clientReportRowsCount').textContent = `${clientReportAliases.length} nomes`;
    document.getElementById('clientReportMappingPanel').style.display = 'block';
    updateClientReportButton();
}
document.getElementById('prepareClientReports').onclick = async () => {
    try {
        clientReportRows = [];
        clientReportAliases = [];
        clientReportMapping = [];
        document.getElementById('clientReportMappingPanel').style.display = 'none';
        document.getElementById('generateClientReports').disabled = true;
        if (!window.XLSX) throw Error('A biblioteca de planilhas não carregou. Verifique a conexão com a internet e recarregue a página.');
        if (!clients.length) throw Error('Cadastre os clientes antes de gerar os relatórios.');
        const file = document.getElementById('clientReportFile').files[0];
        if (!file) throw Error('Selecione a planilha de coletas.');
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
        const mainSheetName = workbook.SheetNames.find(name => norm(name) === norm('Respostas ao formulário 1'));
        if (!mainSheetName) throw Error('A planilha não contém a aba “Respostas ao formulário 1”.');
        const sheet = workbook.Sheets[mainSheetName];
        const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false, dateNF: 'yyyy-mm-dd hh:mm:ss' });
        const validRows = rows.filter(row => reportValue(row, 'Cliente/Condomínio', 'Cliente'));
        if (!validRows.length) throw Error('A aba principal não contém registros com cliente informado.');
        if (!validRows.some(row => reportValue(row, 'Carimbo de data/hora', 'Data/Hora', 'Data'))) {
            throw Error('A aba principal não contém a coluna de data/hora das coletas.');
        }
        clientReportRows = validRows;
        const recognizedDates = validRows.filter(row =>
            reportDate(reportValue(row, 'Carimbo de data/hora', 'Data/Hora', 'Data')) !== null
        ).length;
        if (!recognizedDates) {
            throw Error('Não foi possível reconhecer as datas da planilha. Confira o formato da coluna de data/hora.');
        }
        const groups = new Map();
        validRows.forEach(row => {
            const name = String(reportValue(row, 'Cliente/Condomínio', 'Cliente')).trim();
            const key = norm(name);
            if (!groups.has(key)) groups.set(key, { name, count: 0 });
            groups.get(key).count++;
        });
        clientReportAliases = [...groups.values()];
        clientReportMapping = clientReportAliases.map(alias => suggestedReportClient(alias.name));
        const periodInput = document.getElementById('clientReportPeriod');
        if (!periodInput.value) {
            const firstDate = validRows.map(row => reportDate(reportValue(row, 'Carimbo de data/hora', 'Data/Hora', 'Data')))
                .find(date => date !== null);
            periodInput.value = reportPeriodFromDate(firstDate);
        }
        buildClientReportMappings();
        msg('clientReportStatus', `${validRows.length} coletas carregadas de “${mainSheetName}”. Confira o período e os vínculos.`);
        document.getElementById('clientReportGenerateStatus').textContent = '';
    } catch (error) {
        msg('clientReportStatus', error.message, 'err');
    }
};
function drawClientReportTableHeader(doc, columns, x, y) {
    const height = 8;
    doc.setFillColor(0, 131, 163);
    doc.rect(x, y, columns.reduce((sum, column) => sum + column.width, 0), height, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.7);
    doc.setTextColor(255, 255, 255);
    let currentX = x;
    columns.forEach(column => {
        const lines = doc.splitTextToSize(column.label, column.width - 3);
        doc.text(lines, currentX + 1.5, y + 3.2);
        currentX += column.width;
    });
    doc.setTextColor(51, 51, 51);
    return y + height;
}
function createClientReportPdf(client, rows, period, logoBase64) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 10;
    const columns = [
        { key: 'date', label: 'Data e hora', width: 31 },
        { key: 'pool', label: 'Cliente / ponto', width: 30 },
        { key: 'chlorine', label: 'Cloro (ppm)', width: 17 },
        { key: 'ph', label: 'pH', width: 14 },
        { key: 'alkalinity', label: 'Alcalinidade (ppm)', width: 22 },
        { key: 'treatment', label: 'Tratamento realizado', width: 55 },
        { key: 'responsible', label: 'Responsável', width: 26 },
        { key: 'technical', label: 'Avaliação técnica', width: 42 },
        { key: 'visual', label: 'Aspecto visual', width: 40 }
    ];
    const stats = reportSummaries(rows);
    const [year, month] = period.split('-');
    const periodText = `${month}/${year}`;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 131, 163);
    doc.setFontSize(9);
    doc.text('ACQUA TEC ANÁLISES', margin, 10);
    doc.setFontSize(15);
    doc.text('REGISTRO MENSAL DE ATIVIDADES', margin, 18);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 51, 51);
    doc.setFontSize(10);
    doc.text(`Cliente: ${client.Cliente}`, margin, 25, { maxWidth: 225 });
    doc.text(`Período: ${periodText}`, margin, 31);
    if (logoBase64) doc.addImage(logoBase64, 'PNG', pageWidth - 37, 5, 27, 18);

    const metrics = [
        ['Total de coletas', String(stats.count)],
        ['Média de cloro (ppm)', reportNumberText(stats.chlorine)],
        ['Média de pH', reportNumberText(stats.ph)],
        ['Média de alcalinidade (ppm)', reportNumberText(stats.alkalinity)],
        ['Cloro zerado', String(stats.zeroChlorine)]
    ];
    const cardY = 35, cardHeight = 14, cardWidth = (pageWidth - margin * 2) / metrics.length;
    metrics.forEach((metric, index) => {
        const x = margin + index * cardWidth;
        doc.setFillColor(240, 247, 248);
        doc.roundedRect(x + 1, cardY, cardWidth - 2, cardHeight, 1, 1, 'F');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.setTextColor(80, 90, 95);
        doc.text(metric[0], x + 3, cardY + 5);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(0, 131, 163);
        doc.text(metric[1], x + 3, cardY + 11);
    });
    let y = drawClientReportTableHeader(doc, columns, margin, 52);
    rows.forEach(row => {
        const date = reportDate(reportValue(row, 'Carimbo de data/hora', 'Data/Hora', 'Data'));
        const values = {
            date: date ? date.toLocaleString('pt-BR') : 'Data inválida',
            pool: reportValue(row, 'Cliente/Condomínio', 'Cliente'),
            chlorine: reportDisplayNumber(reportValue(row, 'Cloro Livre')),
            ph: reportDisplayNumber(reportValue(row, 'PH', 'pH')),
            alkalinity: reportDisplayNumber(reportValue(row, 'Alcalinidade')),
            treatment: reportValue(row, 'Tratamento realizado', 'Tratamento'),
            responsible: reportValue(row, 'Responsável', 'Responsavel'),
            technical: reportValue(row, 'Avaliação Técnica', 'Observações', 'Observacao'),
            visual: reportValue(row, 'Aspecto Visual')
        };
        const cellLines = columns.map(column => {
            const value = values[column.key];
            return doc.splitTextToSize(value === '' || value === null || value === undefined ? '—' : String(value), column.width - 3);
        });
        const rowHeight = Math.max(6, ...cellLines.map(lines => lines.length * 3.1 + 2));
        if (y + rowHeight > pageHeight - 10) {
            doc.addPage();
            y = drawClientReportTableHeader(doc, columns, margin, 10);
        }
        let x = margin;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        doc.setTextColor(51, 51, 51);
        columns.forEach((column, index) => {
            doc.text(cellLines[index], x + 1.5, y + 3.2);
            x += column.width;
        });
        doc.setDrawColor(224, 232, 234);
        doc.line(margin, y + rowHeight, pageWidth - margin, y + rowHeight);
        y += rowHeight;
    });
    doc.setFontSize(7);
    doc.setTextColor(100, 100, 100);
    doc.text(`Gerado em ${new Date().toLocaleString('pt-BR')}`, margin, pageHeight - 4);
    const filename = `Registro_Mensal_${reportSafeName(client.Cliente)}_${year}-${month}.pdf`;
    return { filename, pdf: doc.output('arraybuffer') };
}
document.getElementById('generateClientReports').onclick = async () => {
    try {
        if (!window.jspdf || !window.JSZip) throw Error('As bibliotecas de PDF/ZIP não carregaram. Verifique a conexão com a internet e recarregue a página.');
        const period = document.getElementById('clientReportPeriod').value;
        if (!/^\d{4}-\d{2}$/.test(period)) throw Error('Selecione o período dos relatórios.');
        if (clientReportMapping.some(id => !id)) throw Error('Associe todos os nomes da planilha a um cliente.');
        const [year, month] = period.split('-').map(Number);
        const periodRows = clientReportRows.filter(row => {
            const date = reportDate(reportValue(row, 'Carimbo de data/hora', 'Data/Hora', 'Data'));
            return date && date.getFullYear() === year && date.getMonth() + 1 === month;
        });
        if (!periodRows.length) throw Error('Não há coletas no período selecionado.');
        const clientById = new Map(clients.map(client => [client.id, client]));
        const idByAlias = new Map(clientReportAliases.map((alias, index) => [norm(alias.name), clientReportMapping[index]]));
        const grouped = new Map();
        periodRows.forEach(row => {
            const sourceName = String(reportValue(row, 'Cliente/Condomínio', 'Cliente')).trim();
            const clientId = idByAlias.get(norm(sourceName));
            if (!grouped.has(clientId)) grouped.set(clientId, []);
            grouped.get(clientId).push(row);
        });
        if (!confirm(`Gerar ${grouped.size} PDF(s), um por cliente, com ${periodRows.length} coleta(s) de ${String(month).padStart(2, '0')}/${year}, e baixar em um ZIP?`)) return;
        msg('clientReportGenerateStatus', 'Gerando registros mensais em PDF...');
        const logoBase64 = await obterLogoBase64();
        const zip = new JSZip();
        for (const [clientId, rows] of grouped) {
            const client = clientById.get(clientId);
            if (!client) throw Error('Um dos clientes selecionados não está mais cadastrado.');
            const report = createClientReportPdf(client, rows, period, logoBase64);
            zip.file(report.filename, report.pdf);
        }
        const blob = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url;
        link.download = `Registros_Mensais_Clientes_${year}-${String(month).padStart(2, '0')}.zip`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        msg('clientReportGenerateStatus', `${grouped.size} registros mensais em PDF gerados e baixados em ${link.download}.`);
    } catch (error) {
        msg('clientReportGenerateStatus', error.message, 'err');
    }
};

function csvCell(value) { let s = String(value ?? ''); return '"' + s.replace(/"/g, '""') + '"' }
async function hashText(text) {
    if (window.crypto && window.crypto.subtle) {
        const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return ('0000000' + (hash >>> 0).toString(16)).slice(-8);
}
function downloadClientCSV() {
    const headers = ['Nome', 'CNPJ', 'Endereco', 'Responsavel_Tecnico', 'Representante_Nome', 'Representante_CPF'];
    const lines = [
        headers.join(';'),
        ...clients.map(c => [
            csvCell(c.Cliente || ''),
            csvCell(c.CNPJ || ''),
            csvCell(c.Endereco || ''),
            csvCell(c.Responsavel_Tecnico || ''),
            csvCell(c.Representante_Nome || ''),
            csvCell(c.Representante_CPF || '')
        ].join(';'))
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = 'clientes_acquatec.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function obterLogoBase64() {
    const img = document.getElementById('logoAcquaTec');

    if (!img) {
        throw new Error('Elemento da logo não encontrado.');
    }

    if (!img.complete) {
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(
                new Error('Não foi possível carregar a logo.')
            );
        });
    }

    if (!img.naturalWidth) {
        throw new Error('Não foi possível carregar a logo.');
    }

    // Verifica se a imagem está acessível na mesma origem
    const origemImagem = new URL(img.src).origin;

    if (origemImagem !== window.location.origin) {
        throw new Error(
            'A logo está em outro domínio. Utilize uma imagem local na pasta do sistema.'
        );
    }

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;

    const ctx = canvas.getContext('2d');

    if (!ctx) {
        throw new Error('Não foi possível criar o Canvas.');
    }

    ctx.drawImage(img, 0, 0);

    return canvas.toDataURL('image/png');


} document.getElementById('clientCsvList').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
        const rows = parseCSV(await f.text()), imported = rows.map(fromRow).filter(c => c.Cliente);
        for (const c of imported) { const old = clients.find(x => norm(x.Cliente) === norm(c.Cliente)); if (old) Object.assign(old, c, { id: old.id, Representante_Nome: c.Representante_Nome || old.Representante_Nome || '', Representante_CPF: c.Representante_CPF || old.Representante_CPF || '' }); else clients.push(c) }
        await saveClients(); msg('clientStatus', imported.length + ' clientes importados/atualizados a partir do CSV.');
    } catch (err) { msg('clientStatus', 'Erro ao importar CSV: ' + err.message, 'err') }
    e.target.value = '';
};
async function exportBackup() {
    try {
        msg('backupStatus', 'Preparando backup completo...');
        const [clientsResponse, measurementsResponse, importsResponse] = await Promise.all([
            fetch('/api/clients'),
            fetch('/api/measurements'),
            fetch('/api/measurement-imports')
        ]);
        if (!clientsResponse.ok || !measurementsResponse.ok || !importsResponse.ok) {
            throw new Error('Não foi possível carregar todos os dados para o backup.');
        }
        const [currentClients, currentMeasurements, currentImports] = await Promise.all([
            clientsResponse.json(),
            measurementsResponse.json(),
            importsResponse.json()
        ]);
        const backup = {
            app: 'Acqua TEC',
            version: 2,
            exportedAt: new Date().toISOString(),
            clients: currentClients,
            measurements: currentMeasurements,
            measurement_imports: currentImports
        };
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'backup_acquatec_completo.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        msg('backupStatus', `Backup completo exportado: ${currentClients.length} clientes e ${currentMeasurements.length} medições.`);
    } catch (err) {
        msg('backupStatus', err.message, 'err');
    }
}
document.getElementById('restoreFile').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
        const data = JSON.parse(await f.text());
        if (data.app !== 'Acqua TEC' || !Array.isArray(data.clients) ||
            !Array.isArray(data.measurements) || !Array.isArray(data.measurement_imports)) {
            throw Error('Arquivo de backup inválido ou incompleto.');
        }
        if (!confirm(`Restaurar o backup completo? Isso substituirá ${data.clients.length} clientes e ${data.measurements.length} medições atuais.`)) return;
        const response = await fetch('/api/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        const detail = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(detail.error || 'Não foi possível restaurar o backup.');
        await initializeApp();
        msg('backupStatus', `Backup restaurado: ${detail.clientCount} clientes e ${detail.measurementCount} medições.`);
    } catch (err) {
        msg('backupStatus', err.message, 'err');
    } finally {
        e.target.value = '';
    }
};
initializeApp();

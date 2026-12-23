// Shared basics: page elements, money format, element builder, posting data, forms.
const app = document.querySelector('#app'), msg = document.querySelector('#msg');

const rwf = n => 'RWF ' + Number(n).toLocaleString('en');

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
}

async function post(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = out.error; msg.className = "err"; return false; }
  await load();
  msg.textContent = "Done"; msg.className = "";
  return true;
}

async function put(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = out.error; msg.className = 'err'; return null; }
  msg.textContent = 'Done';
  msg.className = '';
  return out;
}

function form(path, fields, label, extra = {}) {
  const inputs = fields.map(([name, hint, type = 'text', options = []]) => {
    if (type === 'select') {
      return el('select', { name, required: true, ariaLabel: hint },
        el('option', { value: '', textContent: hint }),
        ...options.map(o => el('option', { value: o.id, textContent: o.name })));
    }
    const input = el('input', { name, placeholder: hint, type, required: true, ariaLabel: hint });
    return type === 'date' ? el('label', { className: 'soft' }, hint, input) : input;
  });
  return el('form', { onsubmit: e => {
    e.preventDefault();
    post(path, { ...extra, ...Object.fromEntries(new FormData(e.target)) });
  } }, ...inputs, el('button', {}, label));
}

// Shared basics: page elements, money format, element builder, posting data, forms.
const app = document.querySelector('#app'), msg = document.querySelector('#msg');

const rwf = n => 'RWF ' + Number(n).toLocaleString('en');

const translations = {
  en: {
    slogan:'Together for a better future', dashboard:'Dashboard', members:'Members', mySavings:'My savings',
    loans:'Loans', settings:'Settings', logout:'Log out', welcome:'Welcome back!',
    hello:'Good morning!', health:"Here is your group's latest activity.",
    recent:'Recent transactions', none:'No records yet.', date:'Date', activity:'Activity', member:'Member', amount:'Amount',
    save:'Savings', repay:'Loan repayment', loan:'Loan issued',
    cards:['Total savings','Total shares','Available loan','Outstanding loans','Total contributions','Total loans issued','Total repayments','Total expenses'],
    charts:['Savings trends','Loans analysis','Income vs expenses'],
    legend:[[],['Issued','Repaid'],['Income','Expenses']],
    login:'Log in', phone:'Phone', password:'Password'
  },
  rw: {
    slogan:'Twese hamwe ku ejo heza', dashboard:'Incamake', members:'Abanyamuryango', mySavings:'Ubwizigame bwanjye',
    loans:'Inguzanyo', settings:'Igenamiterere', logout:'Sohoka', welcome:'Murakaza neza!',
    hello:'Mwaramutse!', health:'Dore ibikorwa biheruka by’itsinda ryawe.',
    recent:'Ibikorwa biheruka', none:'Nta makuru arahari.', date:'Itariki', activity:'Igikorwa', member:'Umunyamuryango', amount:'Amafaranga',
    save:'Ubwizigame', repay:'Kwishyura inguzanyo', loan:'Inguzanyo yatanzwe',
    cards:['Ubwizigame bwose','Imigabane yose','Inguzanyo ushobora guhabwa','Inguzanyo zitarishyurwa','Imisanzu yose','Inguzanyo zose zatanzwe','Ubwishyu bwose','Amafaranga yose yakoreshejwe'],
    charts:['Imiterere y’ubwizigame','Isesengura ry’inguzanyo','Ayinjiye n’ayasohotse'],
    legend:[[],['Izatanzwe','Izishyuwe'],['Ayinjiye','Ayasohotse']],
    login:'Injira', phone:'Telefone', password:'Ijambo ry’ibanga'
  }
};
let currentLang = localStorage.getItem('ikimina-lang') || 'en';
const t = key => translations[currentLang][key] ?? translations.en[key] ?? key;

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

// Regras de tarefas e notas, usadas pelo navegador (index.html) e pelo servidor
// (aviso diário). Sem dependências e sem DOM. Datas são chaves "AAAA-MM-DD" locais.
//
// Tarefa: { id, text, priority?, due: chave|null, rep: null | {k:"week",days:[0-6]} | {k:"month",n},
//           done, doneAt?, lastDone?, prevDue? }
// Tarefas de cômodo ficam em room.items; as sem cômodo, em state.tasks.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TasksCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const VERSION = 2;
  const pad = n => String(n).padStart(2, "0");
  const key = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const isKey = k => typeof k === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k);
  // Meio-dia evita erro de um dia em mudança de horário de verão.
  const parse = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return key(d); };
  const addMonths = (k, n) => {
    const d = parse(k), day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return key(d);
  };
  const diff = (a, b) => Math.round((parse(a) - parse(b)) / 86400000); // a - b, em dias

  function normRep(rep) {
    if (!rep || typeof rep !== "object") return null;
    if (rep.k === "week") {
      const days = [...new Set((Array.isArray(rep.days) ? rep.days : []).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      return days.length ? { k: "week", days } : null;
    }
    if (rep.k === "month" && rep.n >= 1) return { k: "month", n: Math.floor(rep.n) };
    return null;
  }
  // Próximo dia permitido a partir de `from` (inclusive).
  function weekOnOrAfter(days, from) {
    for (let i = 0; i < 7; i++) { const k = addDays(from, i); if (days.includes(parse(k).getDay())) return k; }
    return from;
  }
  // Prazo que vale hoje. Uma tarefa semanal perdida conta da ocorrência mais
  // recente: a de todo dia aparece como "hoje", não como atrasada há uma semana.
  function effDue(t, today) {
    if (!isKey(t.due)) return null;
    const rep = normRep(t.rep);
    if (t.due >= today || !rep || rep.k !== "week") return t.due;
    for (let i = 0; i < 7; i++) {
      const k = addDays(today, -i);
      if (k <= t.due) return t.due;
      if (rep.days.includes(parse(k).getDay())) return k;
    }
    return t.due;
  }
  function complete(t, today) {
    const rep = normRep(t.rep);
    if (!rep) { t.done = true; t.doneAt = today; return; }
    const due = effDue(t, today) || today;
    t.prevDue = due;
    t.lastDone = today;
    t.done = false;
    t.due = rep.k === "week"
      ? weekOnOrAfter(rep.days, addDays(due > today ? due : today, 1))
      : addMonths(today, rep.n);
  }
  const doneToday = (t, today) => !t.done && !!t.rep && t.lastDone === today;
  function reopen(t) {
    if (t.done) { t.done = false; delete t.doneAt; return; }
    if (t.prevDue) t.due = t.prevDue;
    delete t.prevDue; delete t.lastDone;
  }

  // Converte o formato antigo (dailyTasks e room.notes). Pode rodar várias vezes.
  function migrate(s, today) {
    if (!s || typeof s !== "object") return s;
    today = today || key(new Date());
    if (!Array.isArray(s.tasks)) s.tasks = [];
    for (const d of (Array.isArray(s.dailyTasks) ? s.dailyTasks : [])) {
      if (!d || typeof d.id !== "string" || typeof d.name !== "string") continue;
      if (s.tasks.some(t => t && t.id === d.id)) continue;
      const rep = normRep({ k: "week", days: d.days }) || { k: "week", days: [0, 1, 2, 3, 4, 5, 6] };
      const t = { id: d.id, text: d.name, done: false, due: weekOnOrAfter(rep.days, today), rep };
      if (d.done && d.done[today] && t.due === today) complete(t, today);
      s.tasks.push(t);
    }
    s.dailyTasks = [];
    for (const r of (Array.isArray(s.rooms) ? s.rooms : [])) {
      if (!r || typeof r !== "object") continue;
      if (!Array.isArray(r.noteCards)) r.noteCards = [];
      if (typeof r.notes === "string" && r.notes.trim()) {
        r.noteCards.push({ id: "n-" + r.id, title: "Notas", html: r.notes, pin: false, photos: [] });
      }
      r.notes = "";
    }
    s.taskV = VERSION;
    return s;
  }

  function all(s) {
    const out = [];
    for (const t of (s.tasks || [])) if (t) out.push({ t, room: null });
    for (const room of (s.rooms || [])) for (const t of (room.items || [])) if (t) out.push({ t, room });
    return out;
  }
  const rank = t => t.priority === "alta" ? 0 : t.priority === "baixa" ? 2 : 1;
  // Prazo mais próximo primeiro, sem prazo no fim; empate pela prioridade.
  function sort(list, today) {
    return list.map((x, i) => ({ x, i, d: effDue(x.t, today) || "9999" }))
      .sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : rank(a.x.t) - rank(b.x.t) || a.i - b.i)
      .map(o => o.x);
  }
  // Tudo que precisa ser feito hoje: atrasadas + as que vencem hoje.
  function pending(s, today) {
    return sort(all(s).filter(({ t }) => { const d = effDue(t, today); return !t.done && d && d <= today; }), today);
  }
  // Aviso único do dia; null quando não há nada pendente.
  function digest(s, today, max = 10) {
    const list = pending(s, today);
    if (!list.length) return null;
    const lines = list.slice(0, max).map(({ t, room }) => {
      const text = String(t.text || "").slice(0, 80);
      return "• " + text + (room && room.name ? " (" + room.name + ")" : "") + (effDue(t, today) < today ? ", atrasada" : "");
    });
    if (list.length > max) lines.push("e mais " + (list.length - max));
    return { title: list.length === 1 ? "1 tarefa para hoje" : list.length + " tarefas para hoje", body: lines.join("\n") };
  }
  return { VERSION, key, isKey, parse, addDays, addMonths, diff, normRep, weekOnOrAfter, effDue, complete, doneToday, reopen, migrate, all, sort, pending, digest };
});

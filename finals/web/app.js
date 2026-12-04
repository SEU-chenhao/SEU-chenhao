const $ = id => document.getElementById(id);

async function loadBank() {
  const embedded = $("bank");
  if (embedded) return JSON.parse(embedded.textContent);

  const response = await fetch(new URL("./data/questions.json", document.baseURI), { cache: "no-cache" });
  if (!response.ok) throw new Error("Question bank HTTP " + response.status);
  return response.json();
}

const bank = await loadBank().catch(error => {
  $("loading").textContent = location.protocol === "file:"
    ? "本地练习请打开构建后的 dist/index.html。"
    : "题库暂时无法读取，请稍后刷新页面。";
  throw error;
});

const questions = new Map(bank.questions.map(question => [question.id, question]));
const sources = new Map(bank.sources.map(source => [source.id, source]));
const rounds = new Map(bank.rounds.map(round => [round.id, round]));
const practiceSets = new Map(bank.practiceSets.map(set => [set.round, set]));
const types = { single: "单选题", multiple: "多选题", boolean: "判断题", fill: "填空题", clue: "线索作答" };
const modeNames = { all: "全部题目", wrong: "错题本", saved: "收藏" };
const storageKey = "seu-history-review-finals-2026-v1";
const pageSize = 18;
const letters = "ABCD";

function make(tag, className = "", content = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
}

function button(label, className, action) {
  const node = make("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function link(title, url) {
  const node = make("a", "", title);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

let writable = true;
function read() {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) || {};
  } catch (error) {
    writable = error instanceof SyntaxError;
    return {};
  }
}

const stored = read();
const results = new Map();
for (const [id, result] of Object.entries(stored.results || {})) {
  const question = questions.get(id);
  if (question && Array.isArray(result?.response) && typeof result.correct === "boolean") {
    const oldFormat = question.previousType && !result.type;
    const response = oldFormat ? (result.correct ? [...question.answer] : []) : result.response;
    results.set(id, { response, correct: grade(question, response), type: question.type });
  }
}
const favorites = new Set((Array.isArray(stored.favorites) ? stored.favorites : []).filter(id => questions.has(id)));
const filters = {
  round: rounds.has(stored.round) ? stored.round : "",
  topic: sources.has(stored.topic) ? stored.topic : "",
  kind: Object.hasOwn(types, stored.kind) ? stored.kind : "",
};
let mode = Object.hasOwn(modeNames, stored.mode) ? stored.mode : "all";
let practice = false;
let order = Array.isArray(stored.order) && new Set(stored.order).size === questions.size
  && stored.order.length === questions.size && stored.order.every(id => questions.has(id)) ? stored.order : null;
let cursor = 0;
let gridPage = 0;
let deck = [];
let roundResults = new Map();
let retryId = null;
let rushTimer;

function isWritten(question) {
  return question.type === "fill" || question.type === "clue";
}

function persist() {
  if (!writable) {
    $("storage-note").textContent = "浏览器存储不可用，刷新将清除本次复习记录。";
    return;
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      results: Object.fromEntries(results), favorites: [...favorites],
      ...filters, mode, order, current: deck[cursor],
    }));
  } catch {
    writable = false;
    $("storage-note").textContent = "浏览器存储不可用，刷新将清除本次复习记录。";
  }
}

function normalize(text) {
  return String(text).normalize("NFKC").toLocaleLowerCase("zh-CN")
    .replace(/[\p{White_Space}\p{Punctuation}]/gu, "");
}

function grade(question, response) {
  if (isWritten(question)) {
    return question.fields.length === response.length && question.fields.every((field, index) =>
      field.accepted.some(answer => normalize(answer) === normalize(response[index])));
  }
  return question.answer.length === response.length &&
    question.answer.every(index => response.includes(index));
}

function answerText(question) {
  if (isWritten(question)) return question.fields.map(field => field.accepted[0]).join("；");
  if (question.type === "boolean") return question.options[question.answer[0]];
  return question.answer.map(index => letters[index] + " " + question.options[index]).join("；");
}

function setSelect(id, label, options, selected) {
  $(id).replaceChildren(new Option(label, ""), ...options.map(([value, name]) => new Option(name, value)));
  $(id).value = selected;
}

function resetFilters() {
  Object.assign(filters, { round: "", topic: "", kind: "" });
}

function refreshDeck(preferredId) {
  const practiceSet = mode === "all" && practiceSets.get(filters.round);
  if (!practiceSet) practice = false;
  const roundSources = bank.sources.filter(source => !filters.round || source.round === filters.round);
  if (!roundSources.some(source => source.id === filters.topic)) filters.topic = "";
  setSelect("topic", "全部专题", roundSources.map(({ id, topic }) => [id, topic]), filters.topic);
  const availableTypes = new Set(bank.questions
    .filter(question => (!filters.round || sources.get(question.source).round === filters.round)
      && (!filters.topic || question.source === filters.topic)).map(question => question.type));
  if (!availableTypes.has(filters.kind)) filters.kind = "";
  setSelect("kind", "全部题型", Object.entries(types).filter(([type]) => availableTypes.has(type)), filters.kind);

  deck = practice ? [...practiceSet.questions] : (order || [...questions.keys()]).filter(id => {
    const question = questions.get(id);
    const inMode = mode === "all" || (mode === "wrong"
      ? results.get(id)?.correct === false : favorites.has(id));
    return inMode && (!filters.round || sources.get(question.source).round === filters.round)
      && (!filters.topic || question.source === filters.topic)
      && (!filters.kind || question.type === filters.kind);
  });
  cursor = Math.max(0, deck.indexOf(preferredId));
  gridPage = Math.floor(cursor / pageSize);
  roundResults = new Map();
  retryId = null;
  $("order").setAttribute("aria-pressed", String(Boolean(order)));
  $("order").textContent = order ? "恢复原序" : "随机顺序";
  $("order").hidden = practice;
  $("filters").hidden = practice;
  $("practice").hidden = !practiceSet;
  $("practice").setAttribute("aria-pressed", String(practice));
  if (practiceSet) {
    $("practice").textContent = practice ? "退出模拟" : practiceSet.questions.length + " 题模拟";
  }
  for (const item of document.querySelectorAll("[data-mode]")) {
    item.setAttribute("aria-current", String(item.dataset.mode === mode));
  }
  for (const item of document.querySelectorAll("[data-round]")) {
    item.setAttribute("aria-current", String(item.dataset.round === filters.round));
  }
  $("round-guide").textContent = practice ? practiceSet.guide : rounds.get(filters.round)?.guide || bank.overview;
  render();
}

function displayResult(id) {
  if (retryId === id) return undefined;
  return practice || mode === "wrong" ? roundResults.get(id) : results.get(id);
}

function goTo(index) {
  if (index < 0 || index >= deck.length) return;
  retryId = null;
  cursor = index;
  gridPage = Math.floor(cursor / pageSize);
  $("announcement").textContent = "";
  render();
  $("question-title")?.focus();
}

function makeOption(question, index, result) {
  const node = make("label", "option");
  const input = make("input");
  input.name = "option";
  input.type = question.type === "multiple" ? "checkbox" : "radio";
  input.value = String(index);
  input.checked = Boolean(result?.response.includes(index));
  input.disabled = Boolean(result);
  const label = make("span");
  if (question.type !== "boolean") label.append(make("span", "option-code", letters[index]));
  label.append(question.options[index]);
  node.append(input, label);
  if (result && question.answer.includes(index)) {
    node.classList.add("ok");
    node.append(make("span", "option-success", "正确答案"));
  } else if (result && input.checked) {
    node.classList.add("miss");
    node.append(make("span", "option-error", "选错"));
  }
  return node;
}

function makeField(field, index, result) {
  const label = make("label", "fill", field.label);
  const input = make("input");
  input.type = "text";
  input.name = "fill";
  input.maxLength = 120;
  input.autocomplete = "off";
  input.disabled = Boolean(result);
  input.value = result?.response[index] || "";
  label.append(input);
  return label;
}

function feedbackNode(question, result) {
  const node = make("section", "feedback" + (result.correct ? " correct" : ""));
  const title = make("h3", "", result.expired ? "本题作废" : result.correct ? "回答正确" : "这道题答错了");
  title.id = "feedback-title";
  title.tabIndex = -1;
  node.append(title);
  if (result.expired) node.append(make("p", "", result.expired));
  node.append(make("p", "", "参考答案　" + answerText(question)), make("p", "", question.analysis));
  if (question.note) node.append(make("p", "", question.note));
  if (question.references) {
    const list = make("ul");
    for (const source of question.references) {
      const item = make("li");
      item.append(link(source.title, source.url));
      list.append(item);
    }
    node.append(list);
  }
  return node;
}

function toggleFavorite(id, node) {
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  node.textContent = favorites.has(id) ? "已收藏" : "收藏本题";
  node.setAttribute("aria-pressed", String(favorites.has(id)));
  renderSidebar();
  persist();
}

function setMode(next) {
  mode = next;
  practice = false;
  resetFilters();
  refreshDeck();
}

function renderEmpty(host) {
  const empty = make("div", "empty");
  const filtered = Object.values(filters).some(Boolean);
  const title = filtered ? "没有符合筛选条件的题目" : mode === "wrong" ? "错题本暂无题目" : "暂无收藏";
  const message = filtered ? "清除筛选后可以查看当前练习范围内的全部题目。"
    : mode === "wrong" ? "在练习中答错的题目会自动收录，回练答对后移出。"
      : "在答题区选择“收藏本题”，之后可以在这里集中复习。";
  const heading = make("h2", "", title);
  heading.id = "question-title";
  heading.tabIndex = -1;
  empty.append(heading, make("p", "", message), button(filtered ? "清除筛选" : "开始练习", "primary", () => {
    if (filtered) {
      resetFilters();
      refreshDeck();
    } else {
      setMode("all");
    }
  }));
  host.append(empty);
}

function showSummary() {
  const answered = deck.map(displayResult).filter(Boolean);
  const expired = answered.filter(result => result.expired).length;
  const correct = answered.filter(result => result.correct).length;
  const node = make("div", "empty");
  const heading = make("h2", "", "本组练习小结");
  heading.tabIndex = -1;
  const summary = "共 " + deck.length + " 题，已作答 " + (answered.length - expired) + " 题，答对 " + correct + " 题";
  node.append(heading, make("p", "", summary + (expired ? "，作废 " + expired + " 题。" : "。")));
  const actions = make("div", "question-actions");
  actions.append(
    button("返回题目", "outlined", () => goTo(cursor)),
    button("查看错题本", "outlined", () => setMode("wrong")),
  );
  node.append(actions);
  $("question").replaceChildren(node);
  heading.focus();
}

function recordAnswer(question, response) {
  const record = { response, correct: grade(question, response), type: question.type };
  results.set(question.id, record);
  roundResults.set(question.id, record);
  retryId = null;
  render();
  $("feedback-title").focus();
  $("announcement").textContent = record.correct ? "回答正确" : "回答错误，已收录错题本";
}

function cluePanel(clues, answered, onLastClue) {
  const panel = make("div", "clue-box");
  const list = make("ol");
  const showNext = () => {
    list.append(make("li", "", clues[list.children.length]));
    const remaining = clues.length - list.children.length;
    reveal.disabled = remaining === 0;
    reveal.textContent = remaining ? "揭示下一条（剩 " + remaining + " 条）" : "已展示全部线索";
    if (!remaining) onLastClue?.();
  };
  const reveal = button("揭示下一条", "outlined", showNext);
  list.setAttribute("aria-live", "polite");
  panel.append(list);
  if (answered) {
    list.append(...clues.map(clue => make("li", "", clue)));
  } else {
    showNext();
    panel.append(reveal);
  }
  return panel;
}

function countDown(deadline, status, onEnd, prefix = "") {
  clearInterval(rushTimer);
  const update = () => {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    status.textContent = remaining ? prefix + remaining + " 秒" : "时间到";
    if (!remaining) {
      clearInterval(rushTimer);
      onEnd();
    }
  };
  rushTimer = setInterval(update, 100);
  update();
}

function timerPanel(seconds, label) {
  const panel = make("div", "timer");
  const status = make("span", "timer-status");
  status.setAttribute("role", "timer");
  const start = button("启动 " + seconds + " 秒" + label + "计时", "outlined", () => {
    start.disabled = true;
    countDown(Date.now() + seconds * 1000, status, () => {
      start.disabled = false;
      $("announcement").textContent = label + "计时结束";
    });
  });
  panel.append(start, status);
  return panel;
}

function expireClue(question, message) {
  roundResults.set(question.id, { response: [], correct: false, expired: message });
  retryId = null;
  render();
  $("feedback-title").focus();
  $("announcement").textContent = "本题作废，已公布答案";
}

function clueTimer(question, onClaim) {
  const panel = make("div", "timer");
  const status = make("span", "timer-status");
  status.setAttribute("role", "timer");
  let finalClueDeadline = Infinity;
  let answerDeadline = 0;
  const afterFinalClue = "四条线索读完后 10 秒内未答出。";
  const claim = button("抢答（5 秒）", "outlined", () => {
    const deadline = Date.now() + 5000;
    answerDeadline = Math.min(deadline, finalClueDeadline);
    claim.disabled = true;
    onClaim();
    const message = finalClueDeadline <= deadline ? afterFinalClue : "取得抢答权后 5 秒内未提交答案。";
    countDown(answerDeadline, status, () => expireClue(question, message), "作答剩余 ");
  });
  panel.append(claim, status);
  return {
    panel,
    canAnswer: () => Date.now() < answerDeadline,
    onLastClue() {
      finalClueDeadline = Date.now() + 10000;
      if (!claim.disabled) {
        countDown(finalClueDeadline, status, () => expireClue(question, afterFinalClue), "等候抢答 ");
      }
    },
  };
}

function revealOptions(choices) {
  let visible = 1;
  for (const choice of choices.slice(visible)) choice.hidden = true;
  const reveal = button("展示下一选项（剩 " + (choices.length - visible) + " 项）", "outlined", () => {
    choices[visible++].hidden = false;
    reveal.disabled = visible === choices.length;
    reveal.textContent = reveal.disabled ? "已展示全部选项" : "展示下一选项（剩 " + (choices.length - visible) + " 项）";
  });
  const panel = make("div", "timer");
  panel.append(reveal);
  return panel;
}

function renderQuestion() {
  clearInterval(rushTimer);
  const host = $("question");
  host.replaceChildren();
  const question = questions.get(deck[cursor]);
  if (!question) {
    renderEmpty(host);
    return;
  }
  const result = displayResult(question.id);
  const source = sources.get(question.source);
  const meta = make("div", "question-meta");
  const tags = make("div");
  tags.append(make("span", "type", types[question.type]), make("span", "", source.topic),
    make("span", "", "第 " + (cursor + 1) + " / " + deck.length + " 题"));
  const mark = button(favorites.has(question.id) ? "已收藏" : "收藏本题", "text-button bookmark",
    () => toggleFavorite(question.id, mark));
  mark.setAttribute("aria-pressed", String(favorites.has(question.id)));
  meta.append(tags, mark);
  const title = make("h2", "question-title", question.prompt);
  title.id = "question-title";
  title.tabIndex = -1;
  host.append(meta, title);
  const timedClue = practice && source.round === "clue" && !result;
  const form = make("form");
  const timing = timedClue ? clueTimer(question, () => {
    form.querySelectorAll("input[name=fill]").forEach(input => { input.disabled = false; });
    form.querySelector("input[name=fill]").focus();
  }) : null;
  if (question.clues) host.append(cluePanel(question.clues, Boolean(result), timing?.onLastClue));
  if (timing) host.append(timing.panel);
  if (!result) {
    if (source.round === "required" && practice) host.append(timerPanel(10, "作答"));
    if (source.round === "contest") host.append(timerPanel(10, "抢答"));
    if (source.id === "film-support") host.append(timerPanel(10, "后援团"));
    else if ((!timing && source.round === "clue") || source.round === "song" || source.round === "film") {
      host.append(timerPanel(5, "抢答"));
    }
  }
  const multiSelect = !result && question.type === "multiple";
  if (multiSelect) {
    const hint = make("p", "hint", "选择 " + question.answer.length + " 项后自动判分。");
    hint.id = "choice-hint";
    host.append(hint);
  }

  const options = make("fieldset", "options");
  options.setAttribute("aria-labelledby", title.id);
  if (multiSelect) options.setAttribute("aria-describedby", "choice-hint");
  if (isWritten(question)) {
    options.append(...question.fields.map((field, index) => makeField(field, index, result)));
    if (timedClue) options.querySelectorAll("input").forEach(input => { input.disabled = true; });
  } else {
    const choices = question.options.map((_, index) => makeOption(question, index, result));
    if (!result && source.round === "contest") host.append(revealOptions(choices));
    options.append(...choices);
  }
  form.append(options);
  if (result) form.append(feedbackNode(question, result));

  const actions = make("div", "question-actions");
  const previous = button("上一题", "outlined", () => goTo(cursor - 1));
  previous.disabled = cursor === 0;
  const last = cursor === deck.length - 1;
  const next = button(last ? "查看小结" : "下一题", result ? "primary" : "outlined",
    () => last ? showSummary() : goTo(cursor + 1));
  actions.append(previous);
  if (result) {
    if (result.correct && question.followUp) {
      actions.append(button("练习后援团追问", "outlined", () => {
        mode = "all";
        practice = false;
        Object.assign(filters, { round: "film", topic: "film-support", kind: "" });
        refreshDeck(question.followUp);
        $("question-title").focus();
      }));
    }
    actions.append(button("重新作答", "text-button", () => {
      retryId = question.id;
      renderQuestion();
      $("question-title").focus();
    }), next);
  } else if (isWritten(question)) {
    const submit = make("button", "primary", "提交答案");
    submit.type = "submit";
    const selected = () => new FormData(form).getAll("fill");
    const canSubmit = response => (!timing || timing.canAnswer()) && response.length === question.fields.length
      && response.every(value => normalize(value));
    submit.disabled = true;
    form.addEventListener("input", () => { submit.disabled = !canSubmit(selected()); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const response = selected();
      if (!canSubmit(response)) return;
      recordAnswer(question, response);
    });
    actions.append(next, submit);
  } else {
    options.addEventListener("change", () => {
      const response = new FormData(form).getAll("option").map(Number);
      if (response.length === question.answer.length) recordAnswer(question, response);
    });
    actions.append(next);
  }
  form.append(actions);
  const document = source.document.includes("流程注意事项") ? "决赛流程注意事项" : "决赛备赛指引";
  const citation = make("p", "question-source", "复习范围　" + document + "第 " + source.pages + " 页");
  host.append(form, citation);
}

function renderSidebar() {
  const allResults = [...results.values()];
  const correct = allResults.filter(result => result.correct).length;
  $("wrong-count").textContent = String(allResults.length - correct);
  $("saved-count").textContent = String(favorites.size);
  $("attempted").textContent = allResults.length + " / " + questions.size;
  $("accuracy").textContent = allResults.length ? Math.round(correct * 100 / allResults.length) + "%" : "—";
  $("progress").max = questions.size;
  $("progress").value = allResults.length;
  $("deck-size").textContent = deck.length + " 题";
  const totalPages = Math.ceil(deck.length / pageSize);
  const begin = gridPage * pageSize;
  const numberButtons = deck.slice(begin, begin + pageSize).map((id, index) => {
    const result = practice ? roundResults.get(id) : results.get(id);
    const position = begin + index;
    const status = !result ? "未答" : result.expired ? "作废" : result.correct ? "答对" : "答错";
    const node = button(String(position + 1), !result || result.expired ? "" : result.correct ? "correct" : "wrong",
      () => goTo(position));
    node.setAttribute("aria-label", "第 " + (position + 1) + " 题，" + status);
    node.setAttribute("aria-current", String(position === cursor));
    return node;
  });
  $("number-grid").replaceChildren(...numberButtons);
  $("grid-footer").hidden = totalPages <= 1;
  $("grid-prev").disabled = gridPage === 0;
  $("grid-next").disabled = gridPage >= totalPages - 1;
  $("grid-page").textContent = (gridPage + 1) + " / " + totalPages;
}

function render() {
  renderQuestion();
  renderSidebar();
  persist();
}

for (const key of ["topic", "kind"]) {
  $(key).addEventListener("change", () => {
    filters[key] = $(key).value;
    refreshDeck();
  });
}
for (const item of document.querySelectorAll("[data-mode]")) {
  item.addEventListener("click", () => setMode(item.dataset.mode));
}
$("practice").addEventListener("click", () => {
  practice = !practice;
  refreshDeck();
  $("question-title")?.focus();
});
$("order").addEventListener("click", () => {
  if (order) {
    order = null;
  } else {
    order = [...questions.keys()];
    for (let index = order.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1));
      [order[index], order[swap]] = [order[swap], order[index]];
    }
  }
  refreshDeck();
});
$("grid-prev").addEventListener("click", () => { gridPage--; renderSidebar(); });
$("grid-next").addEventListener("click", () => { gridPage++; renderSidebar(); });
$("show-sources").addEventListener("click", () => $("sources").showModal());
$("download-bank").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(bank, null, 2) + "\n"], { type: "application/json" }));
  const download = make("a");
  download.href = url;
  download.download = "党史国情知识竞赛-决赛题库.json";
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
for (const { id, label } of [{ id: "", label: "全部环节" }, ...bank.rounds]) {
  const count = bank.sources.filter(source => !id || source.round === id)
    .reduce((total, source) => total + source.count, 0);
  const tab = button(label, "round-tab", () => {
    practice = false;
    filters.round = id;
    filters.topic = "";
    filters.kind = "";
    refreshDeck();
  });
  tab.dataset.round = id;
  tab.append(make("span", "", String(count)));
  $("rounds").append(tab);
}
for (const round of bank.rounds) {
  const row = make("li");
  row.append(make("strong", "", round.label), "　" + round.guide);
  $("source-list").append(row);
}
$("bank-size").textContent = String(questions.size);
$("page-title").textContent = bank.title;
$("publisher").textContent = bank.publisher;
$("edition").textContent = "长征与交通 · " + bank.checkedOn + " 更新";
document.title = bank.title;
$("source-summary").textContent = "收录 " + questions.size + " 道原创模拟与加练题。逐题核对资料见作答后的解析。";
if (bank.sourceNote) {
  $("source-note").textContent = bank.sourceNote;
  $("source-note").hidden = false;
}
refreshDeck(stored.current);
$("loading").hidden = true;
$("review").hidden = false;

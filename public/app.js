import { accountRequest, accountSessionToken, initializeAccount } from './account.js';
import { ageFromBirthDate, regionFromEthnicity } from './profile-details.js';
import { choiceText, language, questionText, t } from './locale.js';
import { shuffleQuestions } from './question-order.js';

const assessments = [
  { id: 'anxiety_moderate', title: 'Anxiety', icon: '≈', tone: 'sage', description: 'Reflect on worry, fear, and physical signs of anxiety.' },
  { id: 'depression_moderate', title: 'Depression symptoms', icon: '◐', tone: 'lilac', description: 'Check in on low mood, motivation, and enjoyment.' },
  { id: 'stress_moderate', title: 'Stress', icon: '✳', tone: 'peach', description: 'Consider tension, irritability, and how hard it has been to unwind.' },
];
const severityAssessments = [
  { ...assessments[0], id: 'anxiety_multiclass_v2', title: 'Anxiety severity' },
  { ...assessments[1], id: 'depression_multiclass', title: 'Depression severity' },
  { ...assessments[2], id: 'stress_multiclass', title: 'Stress severity' },
];
const home = document.querySelector('#home');
const chat = document.querySelector('#chat');
const chatForm = document.querySelector('#chat-form');
const chatThread = document.querySelector('#chat-messages');
const chatStatus = document.querySelector('#chat-status');
const chatInput = document.querySelector('#chat-input');
const chatSend = chatForm.querySelector('button');
let chatMessages = [];
const displayAd = document.querySelector('.display-ad');
let adScript;
let adRequested = false;
let adEligible = false;
let adFailed = false;
const flow = document.querySelector('#flow');
const title = document.querySelector('#flow-title');
const panel = document.querySelector('#panel');
const profile = document.querySelector('#profile');
const profileForm = document.querySelector('#profile-form');
const profileStatus = document.querySelector('#profile-status');
const profileKey = 'stillpoint-profile';
let session;
let accountSession = null;
let accountProfile = {};
let profileLoad;
let profileMutation = false;
let onboarding = false;
let accountInitialized = false;
let chosenMood = '';
const profileStorage = document.querySelector('#profile-storage');
const historySection = document.querySelector('#feeling-history');
const historyList = document.querySelector('#history-list');
const historyStatus = document.querySelector('#history-status');
const dailyActions = document.querySelector('#daily-actions');
const dailyStatus = document.querySelector('#daily-status');
const saveFeeling = document.querySelector('#save-feeling');
const questionnaires = new Map();

chatForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const content = chatInput.value.trim();
  if (!content || chatSend.disabled) return;
  const identity = accountSession;
  if (!identity) {
    chatStatus.textContent = t('Sign in to send a message.');
    return;
  }
  const input = [...chatMessages.slice(-6), { role: 'user', content }];
  chatSend.disabled = true;
  chatStatus.textContent = t('Waiting for a reply…');
  const userBubble = element('li', t('You') + ': ' + content, 'chat-message chat-user');
  chatThread.append(userBubble);
  userBubble.scrollIntoView({ block: 'nearest' });
  try {
    const { reply, suggestion } = await accountRequest('chat', identity, 'POST', { messages: input, language });
    if (accountSession !== identity) return;
    chatMessages = [...input, { role: 'assistant', content: reply }];
    if (chatInput.value.trim() === content) chatInput.value = '';
    const bubble = element('li', '', 'chat-message');
    bubble.append(element('p', 'Stillpoint: ' + reply));
    const assessment = assessments.find(({ id }) => id === suggestion + '_moderate');
    if (assessment) bubble.append(button(language === 'zh-CN' ? '开始填写' + t(assessment.title) + '问卷'
      : 'Start ' + assessment.title.toLowerCase() + ' questionnaire', () => open(assessment)));
    chatThread.append(bubble);
    bubble.scrollIntoView({ block: 'nearest' });
    chatStatus.textContent = '';
  } catch (error) {
    userBubble.remove();
    if (accountSession === identity) chatStatus.textContent = t(error.message);
  } finally {
    if (accountSession === identity) chatSend.disabled = false;
  }
});

function element(tag, content, className) {
  const node = document.createElement(tag);
  node.textContent = t(content);
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const node = element('button', label, 'button');
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function assessmentCard(assessment) {
  const card = element('article', '', 'card ' + assessment.tone);
  const icon = element('span', assessment.icon, 'icon');
  icon.setAttribute('aria-hidden', 'true');
  card.append(icon, element('h3', assessment.title), element('p', assessment.description),
    button('Start questionnaire', () => open(assessment)));
  return card;
}

const cards = new Map(assessments.map((assessment) => {
  const card = assessmentCard(assessment);
  document.querySelector('#cards').append(card);
  return [assessment.id, card];
}));
document.querySelector('#severity-cards').append(...severityAssessments.map(assessmentCard));

const moods = document.querySelectorAll('[data-mood]');
for (const mood of moods) {
  mood.addEventListener('click', () => {
    chosenMood = mood.dataset.mood;
    dailyStatus.textContent = '';
    saveFeeling.disabled = !accountSession || savingFeeling;
    for (const option of moods) option.setAttribute('aria-pressed', String(option === mood));
    const selected = assessments.find(({ id }) => id === mood.dataset.mood);
    const ordered = selected ? [selected, ...assessments.filter((item) => item !== selected)] : assessments;
    for (const assessment of ordered) {
      const card = cards.get(assessment.id);
      card.classList.toggle('recommended', assessment === selected);
      document.querySelector('#cards').append(card);
    }
    document.querySelector('#suggestion').textContent = selected
      ? (language === 'zh-CN' ? '为你推荐：' + t(selected.title) : 'Suggested for you: ' + selected.title)
      : t('Choose any questionnaire you’d like to explore.');
    if (!accountSession) document.querySelector('#questionnaires-title').focus();
  });
}

function readProfile() {
  if (accountSession) return accountProfile;
  try {
    return JSON.parse(localStorage.getItem(profileKey)) ?? {};
  } catch {
    return {};
  }
}

function finishOnboarding() {
  onboarding = false;
  history.replaceState(null, '', location.pathname + location.search);
  showHomeRoute();
  document.querySelector('#home-title').focus();
}

document.querySelector('#skip-profile').addEventListener('click', () => {
  try {
    localStorage.setItem(profileKey + '-skipped-' + (accountSession ?? 'guest'), '1');
  } catch {
    // Continue for this visit when browser storage is blocked.
  }
  finishOnboarding();
});
document.querySelector('#retry-profile').addEventListener('click', refreshAccountProfile);

function loadProfileForm() {
  const details = readProfile();
  profileForm.elements.namedItem('name').value = details.name ?? '';
  profileForm.elements.namedItem('date_of_birth').value = details.date_of_birth ?? '';
  let review = false;
  for (const name of ['gender', 'ethnicity']) {
    const field = profileForm.elements.namedItem(name);
    let oldValue = String(details[name] ?? '').trim().toLowerCase();
    if (name === 'ethnicity' && oldValue === 'white') oldValue = 'caucasian';
    const choice = [...field.options].find(({ value }) => value.toLowerCase() === oldValue);
    field.value = choice?.value ?? '';
    if (!choice) review = true;
  }
  profileStatus.textContent = review ? 'Review your profile before saving. Some older values fall outside the available options.' : '';
}

function setProfileBusy(busy) {
  for (const control of profileForm.elements) control.disabled = busy;
}

profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const details = Object.fromEntries(new FormData(profileForm));
  const previous = readProfile();
  const age = ageFromBirthDate(details.date_of_birth);
  if (details.date_of_birth && (age === null || age < 16 || age > 120)) {
    profileStatus.textContent = t('Enter a valid date of birth for an age between 16 and 120.');
    return;
  }
  details.name = details.name.trim();
  details.date_of_birth ||= previous.date_of_birth ? null : undefined;
  details.age = age ?? (previous.date_of_birth ? null : Number(previous.age) || null);
  details.region = details.ethnicity ? regionFromEthnicity(details.ethnicity) : undefined;
  if (details.age !== null && (details.age < 16 || details.age > 120)) details.age = null;
  const identity = accountSession;
  if (profileMutation || profileLoad) return;
  profileMutation = true;
  setProfileBusy(true);
  try {
    if (identity) {
      const { profile: saved } = await accountRequest('profile', identity, 'PUT', details);
      if (accountSession !== identity) return;
      accountProfile = saved;
    } else {
      localStorage.setItem(profileKey, JSON.stringify(details));
    }
    loadProfileForm();
    if (onboarding) finishOnboarding();
    profileStatus.textContent = identity ? 'Profile saved to your account.' : 'Profile saved in this browser.';
  } catch (error) {
    if (accountSession === identity) profileStatus.textContent = 'Couldn’t save your profile. ' + error.message;
  } finally {
    if (accountSession === identity) {
      profileMutation = false;
      setProfileBusy(false);
    }
  }
});

document.querySelector('#clear-profile').addEventListener('click', async () => {
  const identity = accountSession;
  if (profileMutation || profileLoad) return;
  profileMutation = true;
  setProfileBusy(true);
  try {
    if (identity) {
      await accountRequest('profile', identity, 'DELETE');
      if (accountSession !== identity) return;
      accountProfile = {};
    } else {
      localStorage.removeItem(profileKey);
    }
    loadProfileForm();
    profileStatus.textContent = t('Profile cleared.');
  } catch {
    if (accountSession === identity) profileStatus.textContent = 'Couldn’t clear your profile. Try again.';
  } finally {
    if (accountSession === identity) {
      profileMutation = false;
      setProfileBusy(false);
    }
  }
});

function localDay() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
}

const moodLabels = new Map([...moods].map((mood) => [mood.dataset.mood, mood.textContent]));
const dayFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
let historyRevision = 0;
let savingFeeling = false;

async function loadFeelings(identity) {
  const revision = ++historyRevision;
  historyStatus.textContent = t('Loading feelings…');
  try {
    const { feelings } = await accountRequest('feelings', identity);
    if (accountSession !== identity || revision !== historyRevision) return;
    historyList.replaceChildren(...feelings.map(({ day, mood }) => {
      const row = element('li', '');
      const date = element('time', dayFormat.format(new Date(day)));
      date.dateTime = day;
      const remove = element('button', 'Delete', 'account-button');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Delete feeling for ' + date.textContent);
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          await accountRequest('feelings', identity, 'DELETE', { day });
          if (accountSession === identity) await loadFeelings(identity);
        } catch {
          if (accountSession === identity) historyStatus.textContent = 'Couldn’t delete this entry. Try again.';
        } finally {
          remove.disabled = false;
        }
      });
      row.append(date, element('span', moodLabels.get(mood) ?? mood), remove);
      return row;
    }));
    historyStatus.textContent = feelings.length ? '' : 'Your saved feelings will appear here.';
  } catch (error) {
    if (accountSession === identity && revision === historyRevision) {
      historyStatus.textContent = 'Couldn’t load daily feelings. ' + error.message;
    }
  }
}

saveFeeling.addEventListener('click', async () => {
  const identity = accountSession;
  if (!identity || !chosenMood || savingFeeling) return;
  savingFeeling = true;
  saveFeeling.disabled = true;
  dailyStatus.textContent = t('Saving today’s feeling…');
  try {
    await accountRequest('feelings', identity, 'PUT', { day: localDay(), mood: chosenMood });
    if (accountSession === identity) {
      dailyStatus.textContent = t('Saved to your daily feelings.');
      if (!profile.hidden) await loadFeelings(identity);
    }
  } catch (error) {
    if (accountSession === identity) dailyStatus.textContent = 'Couldn’t save today’s feeling. ' + error.message;
  } finally {
    if (accountSession === identity) {
      savingFeeling = false;
      saveFeeling.disabled = !chosenMood;
    }
  }
});

function changeAccount(identity) {
  chat.querySelector('.chat-window').hidden = !identity;
  document.querySelector('#chat-sign-in-required').hidden = Boolean(identity);
  chatMessages = [];
  chatThread.replaceChildren();
  chatInput.value = '';
  chatStatus.textContent = '';
  chatSend.disabled = false;
  const wasSignedIn = Boolean(accountSession);
  accountSession = identity;
  profileLoad = undefined;
  profileMutation = false;
  accountProfile = {};
  historyList.replaceChildren();
  historyStatus.textContent = '';
  dailyStatus.textContent = '';
  savingFeeling = false;
  if (wasSignedIn) {
    if (session) showHomeRoute();
    chosenMood = '';
    for (const mood of moods) mood.setAttribute('aria-pressed', 'false');
    document.querySelector('#suggestion').textContent = '';
    for (const card of cards.values()) {
      card.classList.remove('recommended');
      document.querySelector('#cards').append(card);
    }
  }
  dailyActions.hidden = !identity;
  saveFeeling.disabled = !chosenMood || !identity;
  historySection.hidden = !identity;
  profileStorage.textContent = t(identity
    ? 'Optional profile details are saved to your account.'
    : 'Guest profile details are saved in this browser. Sign in to save a profile and track your daily feelings.');
  loadProfileForm();
  setProfileBusy(Boolean(identity));
  if (identity) {
    const pending = refreshAccountProfile();
    if (accountInitialized && onboarding) {
      void pending.then((loaded) => {
        if (loaded && accountSession === identity && Object.keys(readProfile()).length) finishOnboarding();
      });
    }
    if (!profile.hidden) void loadFeelings(identity);
  }
}

function refreshAccountProfile() {
  if (!accountSession || profileLoad || profileMutation) return;
  const identity = accountSession;
  setProfileBusy(true);
  document.querySelector('#retry-profile').hidden = true;
  profileStatus.textContent = t('Loading your account profile…');
  const pending = loadAccountProfile(identity).finally(() => {
    if (profileLoad === pending) profileLoad = undefined;
  });
  profileLoad = pending;
  return pending;
}

async function loadAccountProfile(identity) {
  try {
    const { profile: details } = await accountRequest('profile', identity);
    if (accountSession !== identity) return;
    accountProfile = details ?? {};
    loadProfileForm();
    setProfileBusy(false);
    return true;
  } catch (error) {
    if (accountSession === identity) {
      profileStatus.textContent = 'Couldn’t load your account profile. ' + error.message;
      document.querySelector('#retry-profile').hidden = false;
    }
    return false;
  }
}

function setDisplayAdVisible(visible) {
  adEligible = visible;
  if (!displayAd || adFailed) return;
  if (!visible || adRequested) {
    displayAd.hidden = !visible;
    return;
  }
  const unit = displayAd.querySelector('.adsbygoogle');
  if (!adScript) {
    adScript = document.createElement('script');
    adScript.async = true;
    adScript.crossOrigin = 'anonymous';
    adScript.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + unit.dataset.adClient;
    adScript.addEventListener('load', () => {
      adScript.dataset.loaded = 'true';
      if (adEligible) setDisplayAdVisible(true);
    });
    document.head.append(adScript);
    return;
  }
  if (adScript.dataset.loaded !== 'true') return;
  displayAd.hidden = false;
  adRequested = true;
  try {
    const queue = window.adsbygoogle ??= [];
    queue.requestNonPersonalizedAds = 1;
    queue.push({});
  } catch {
    adFailed = true;
    displayAd.hidden = true;
  }
}

function showHomeRoute() {
  session?.controller.abort();
  session = undefined;
  panel.replaceChildren();
  flow.hidden = true;
  const showProfile = onboarding || location.hash === '#profile';
  const showChat = !showProfile && location.hash === '#chat';
  document.querySelector('#startup-status').hidden = true;
  document.querySelector('#profile-intro').hidden = !onboarding;
  document.querySelector('#skip-profile').hidden = !onboarding;
  profileForm.querySelector('[type="submit"]').textContent = t(onboarding ? 'Save and continue' : 'Save profile');
  profile.hidden = !showProfile;
  home.hidden = showProfile || showChat;
  chat.hidden = !showChat;
  setDisplayAdVisible(!showProfile && !showChat);
  if (showProfile) {
    if (accountSession) {
      void loadFeelings(accountSession);
    } else {
      loadProfileForm();
    }
    document.querySelector('#profile-title').focus();
  } else if (showChat) {
    document.querySelector('#chat-title').focus();
  } else if (location.hash === '#questionnaires') {
    const heading = document.querySelector('#questionnaires-title');
    heading.focus();
    heading.scrollIntoView();
  }
}

window.addEventListener('hashchange', () => {
  if (accountInitialized) showHomeRoute();
});
const accountReady = initializeAccount(changeAccount, (message = 'Sign-in is temporarily unavailable.') => {
  profileStorage.textContent = t(message);
});
void accountReady.then(async () => {
  const loaded = await (profileLoad ?? true);
  let skipped = false;
  try {
    skipped = localStorage.getItem(profileKey + '-skipped-' + (accountSession ?? 'guest')) === '1';
  } catch {
    // Storage may be disabled.
  }
  onboarding = Boolean(loaded && !skipped && !Object.keys(readProfile()).length &&
    (!location.hash || location.hash === '#profile'));
  accountInitialized = true;
  showHomeRoute();
});

async function request(path, options) {
  const response = await fetch('/api/' + path, options);
  const payload = await response.json();
  if (payload.code === 'SCORING_UNAVAILABLE') throw new Error(payload.code);
  if (path === 'results' && [401, 429, 503].includes(response.status)) {
    const error = new Error(payload.message ?? 'Couldn’t submit your assessment.');
    error.showMessage = true;
    throw error;
  }
  if (!response.ok || payload.message) throw new Error('Survey request failed');
  return payload;
}

function loadQuestionnaire(id) {
  const cached = questionnaires.get(id);
  if (cached && cached.expires > Date.now()) return cached.promise;

  const promise = request('survey/' + id).then((survey) => {
    const questions = survey.pages.flatMap((page) => page.questions);
    if (!questions.length || !survey.survey_id || !survey.survey_mode ||
      !questions.every(({ question }) => ['single_select_dropdown', 'number'].includes(question.type))) {
      throw new Error('Unsupported survey');
    }
    return { survey, questions };
  }).catch((error) => {
    if (questionnaires.get(id)?.promise === promise) questionnaires.delete(id);
    throw error;
  });
  questionnaires.set(id, { promise, expires: Date.now() + 5 * 60_000 });
  return promise;
}

for (const { id } of [...assessments, ...severityAssessments]) void loadQuestionnaire(id).catch(() => {});

function notice(message, role = 'status') {
  const node = element('p', message, 'notice');
  node.setAttribute('role', role);
  return node;
}

async function open(assessment) {
  setDisplayAdVisible(false);
  session?.controller.abort();
  const active = { controller: new AbortController(), assessment };
  session = active;
  home.hidden = true;
  chat.hidden = true;
  flow.hidden = false;
  profile.hidden = true;
  title.textContent = language === 'zh-CN' ? t(assessment.title) + '问卷' : assessment.title + ' questionnaire';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  title.focus();
  panel.replaceChildren(notice('Loading questionnaire…'));
  try {
    const [{ survey, questions }] = await Promise.all([
      loadQuestionnaire(assessment.id),
      accountReady.then(() => profileLoad),
    ]);
    if (session === active) renderSurvey(active, survey, questions);
  } catch {
    if (session === active) panel.replaceChildren(
      notice('We couldn’t load this questionnaire. Please try again.', 'alert'),
      button('Try again', () => open(assessment)));
  }
}

function fieldFor(item, details) {
  const { question_id: id, question_text: label, question } = item;
  const wrapper = element('div', '', 'field');
  const caption = element('label', questionText(id, label));
  caption.htmlFor = 'field-' + id;
  const field = document.createElement(question.type === 'number' ? 'input' : 'select');
  field.id = caption.htmlFor;
  field.name = id;
  field.required = true;
  if (question.type === 'number') {
    field.type = 'number';
    field.min = question.min;
    field.max = question.max;
    field.step = question.step;
    if (id === 'age') {
      field.value = ageFromBirthDate(details.date_of_birth) ?? details.age ?? '';
      if (!field.validity.valid) field.value = '';
    }
  } else {
    field.append(new Option(t('Choose an answer'), '', true, true));
    question.choices.forEach((choice, index) => field.append(new Option(choiceText(id, choice, index), choice.value)));
    const value = id === 'region' && Object.hasOwn(details, 'ethnicity')
      ? (details.ethnicity ? regionFromEthnicity(details.ethnicity) : '') : details[id];
    if ((id === 'gender' || id === 'region') && value) {
      const saved = value.trim().toLowerCase();
      const match = question.choices.find(({ text }) => text.trim().toLowerCase() === saved);
      if (match) field.value = match.value;
    }
  }
  if (field.value) {
    const hidden = document.createElement('input');
    hidden.type = 'hidden';
    hidden.name = id;
    hidden.value = field.value;
    return hidden;
  }
  wrapper.append(caption, field);
  return wrapper;
}

function renderSurvey(active, survey, questions) {
  const started = performance.now();
  const form = document.createElement('form');
  const progress = document.createElement('progress');
  progress.setAttribute('aria-label', 'Questions answered');
  const count = element('p', '', 'count');
  const status = notice('');
  const submit = element('button', 'See my result', 'button');
  submit.type = 'submit';
  const details = readProfile();
  const fields = shuffleQuestions(questions).map((item) => fieldFor(item, details));
  const visibleFields = fields.filter((field) => field.type !== 'hidden');
  progress.max = visibleFields.length || 1;
  progress.hidden = count.hidden = visibleFields.length === 0;
  form.append(...fields, status, submit);
  const answered = () => {
    const complete = visibleFields.filter((field) => field.querySelector('input, select').value !== '').length;
    progress.value = complete;
    count.textContent = language === 'zh-CN' ? `已回答 ${complete}/${visibleFields.length} 题` : complete + ' of ' + visibleFields.length + ' answered';
  };
  form.addEventListener('input', answered);
  answered();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const answers = new FormData(form);
    const data = Object.fromEntries(questions.map(({ question_id }) => [question_id, answers.get(question_id)]));
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    status.textContent = t('Calculating your result…');
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (accountSession) headers.Authorization = 'Bearer ' + await accountSessionToken(accountSession);
      const result = await request('results', {
        signal: active.controller.signal,
        method: 'POST',
        headers,
        body: JSON.stringify({
          survey: survey.survey_id, mode: survey.survey_mode, data,
          duration: (performance.now() - started) / 1000,
        }),
      });
      if (session === active) renderResult(active.assessment, result, survey.survey_id);
    } catch (error) {
      if (session === active) status.textContent = error.showMessage ? error.message : error.message === 'SCORING_UNAVAILABLE'
        ? 'The scoring service couldn’t be reached. Your answers are still here. Try again once the connection is available.'
        : 'We couldn’t calculate your result. Your answers are still here. Please try again.';
    } finally {
      submit.disabled = false;
      form.removeAttribute('aria-busy');
    }
  });

  panel.replaceChildren(
    element('p', 'Answer based on how you’ve felt over the past week. When you submit, your answers are sent to the survey service to calculate a result.'),
    ...(visibleFields.length < fields.length ? [element('p', 'Saved profile details will be included with your answers.')] : []),
    count, progress, form);
  setDisplayAdVisible(true);
}

function resultDial(score) {
  const dial = element('div', '', 'result-dial');
  dial.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 286;
  const scale = element('div', '', 'result-dial-scale');
  scale.append(element('span', '0%'), element('span', '50%'), element('span', '100%'));
  dial.append(canvas, scale);

  const context = canvas.getContext('2d');
  if (!context) return dial;
  const x = 280;
  const y = 260;
  const radius = 228;
  const angle = Math.PI + score * Math.PI;
  context.lineWidth = 24;
  context.lineCap = 'round';
  context.beginPath();
  context.arc(x, y, radius, Math.PI, 2 * Math.PI);
  context.strokeStyle = '#b9d6eb';
  context.stroke();
  if (score > 0) {
    context.beginPath();
    context.arc(x, y, radius, Math.PI, angle);
    context.strokeStyle = '#397fb4';
    context.stroke();
  }

  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + Math.cos(angle) * 193, y + Math.sin(angle) * 193);
  context.strokeStyle = '#235b87';
  context.lineWidth = 8;
  context.stroke();
  context.beginPath();
  context.arc(x, y, 13, 0, 2 * Math.PI);
  context.fillStyle = '#235b87';
  context.fill();
  return dial;
}

function renderResult(assessment, result, surveyId) {
  const multiclass = surveyId === 'dass_multiclass';
  const probabilities = result.results;
  const levels = ['Normal', 'Mild', 'Moderate', 'Severe', 'Extremely severe'];
  const validProbability = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
  if (multiclass && (!Array.isArray(probabilities) || probabilities.length !== levels.length ||
      !probabilities.every(validProbability) || !Number.isInteger(result.severity_level) ||
      !levels[result.severity_level])) {
    throw new Error('Unexpected model result');
  }
  if (!multiclass && !validProbability(result.positive)) throw new Error('Unexpected model result');
  const score = multiclass ? Math.min(1, probabilities.slice(2).reduce((sum, value) => sum + value, 0)) : result.positive;
  const label = multiclass ? t('Model likelihood of moderate or higher severity')
    : language === 'zh-CN' ? '模型估计为中度' + t(assessment.title) + '的概率'
      : 'Model likelihood of moderate ' + assessment.title.toLowerCase();
  setDisplayAdVisible(false);
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  const summary = element('div', '', 'result');
  if (multiclass) summary.append(element('p', (language === 'zh-CN' ? '估计严重程度：' : 'Estimated severity: ') + t(levels[result.severity_level])));
  summary.append(element('p', label), resultDial(score), element('strong', percent.format(score)));
  if (multiclass) {
    const breakdown = element('dl', '', 'severity-breakdown');
    levels.forEach((level, index) => breakdown.append(
      element('dt', level), element('dd', percent.format(probabilities[index]))));
    summary.append(breakdown);
  }
  title.textContent = language === 'zh-CN' ? t(assessment.title) + '筛查结果' : assessment.title + ' result';
  const guide = element('section', '', 'field');
  guide.append(element('h2', 'What your result means'),
    element('p', multiclass
      ? 'The estimated severity is the category the model rated most likely. The dial adds the probabilities for moderate, severe, and extremely severe.'
      : 'The percentage is the model’s estimate of how likely your answers are to fall in the moderate screening category.'));
  if (accountSession) {
    const identity = accountSession;
    const explanation = notice('');
    const explain = button('Explain my result', async () => {
      explain.disabled = true;
      explanation.textContent = t('Preparing your explanation…');
      try {
        const { explanation: reply } = await accountRequest('result-explanation', identity, 'POST', {
          topic: assessment.id.split('_')[0], language, ...(multiclass ? { probabilities } : { positive: score }),
        });
        explanation.textContent = reply;
        explain.hidden = true;
      } catch {
        explanation.textContent = t('An AI explanation is unavailable right now. You can still use the guide above.');
        explain.disabled = false;
      }
    });
    guide.append(element('p', 'Request an AI explanation using your score.'), explain, explanation);
  }
  const actions = element('div', '', 'actions');
  actions.append(button('Retake questionnaire', () => open(assessment)));
  if (surveyId === 'dass') {
    const severity = severityAssessments.find(({ id }) => id.split('_')[0] === assessment.id.split('_')[0]);
    if (severity) {
      const startSeverity = button('Take severity questionnaire', () => open(severity));
      startSeverity.classList.add('secondary');
      actions.append(startSeverity);
    }
  }
  panel.replaceChildren(summary, guide, element('p', 'Use this result as a starting point for reflection. If these feelings are affecting your daily life, consider discussing them with a qualified healthcare professional.'), actions);
  title.focus();
  flow.scrollIntoView();
}

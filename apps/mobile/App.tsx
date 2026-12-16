import { ClerkProvider, useAuth, useSignIn, useSignUp } from '@clerk/clerk-expo';
import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useEffect, useState } from 'react';
import chinese from '../../public/zh-CN.json';
import dassChinese from '../../public/dass-zh-CN.json';
import { shuffleQuestions } from '../../public/question-order.js';

type Language = 'en' | 'zh-CN';
const Locale = createContext<Language>('en');
const LanguageSetting = createContext<(language: Language) => void>(() => {});
const copy: Record<string, string> = chinese;
const items: Record<string, string> = dassChinese.items;
const choices: Record<string, string> = dassChinese.choices;

function useCopy() {
  const language = useContext(Locale);
  return { language, t: (text: string) => language === 'zh-CN' ? copy[text] ?? text : text };
}
import { ActivityIndicator, BackHandler, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

const apiUrl = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/+$/, '');
const clerkKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;
const tokenCache = {
  getToken: (key: string) => SecureStore.getItemAsync(key),
  saveToken: (key: string, value: string) => SecureStore.setItemAsync(key, value),
};

const moods = [
  { id: 'anxiety_moderate', feeling: 'Worried or anxious', title: 'Anxiety' },
  { id: 'depression_moderate', feeling: 'Low or down', title: 'Depression symptoms' },
  { id: 'stress_moderate', feeling: 'Stressed or overwhelmed', title: 'Stress' },
  { id: 'okay', feeling: 'Doing okay or unsure', title: '' },
] as const;
const severityAssessments = [
  { id: 'anxiety_multiclass_v2', title: 'Anxiety severity' },
  { id: 'depression_multiclass', title: 'Depression severity' },
  { id: 'stress_multiclass', title: 'Stress severity' },
] as const;
type Mood = typeof moods[number];
type Assessment = Exclude<Mood['id'], 'okay'> | typeof severityAssessments[number]['id'];
type Profile = { age: number | null; gender: string; ethnicity: string; name?: string; date_of_birth?: string | null };
const guestProfileKey = 'stillpoint-guest-profile';
const productDescription = 'Answer short questionnaires about anxiety, depression, and stress.';
type Feeling = { day: string; mood: Mood['id'] };
type Question = {
  question_id: string; question_text: string;
  question: { type: 'number' | 'single_select_dropdown'; min?: number; max?: number; choices?: { text: string; value: string }[] };
};
type Definition = { survey_id: string; survey_mode: string; pages: { questions: Question[] }[] };
const questionnaires = new Map<Assessment, { promise: Promise<Definition>; expires: number }>();
type Account = { accountId: string | null; getToken: () => Promise<string | null>; signOut?: () => Promise<unknown> };
const genders = ['Male', 'Female', 'Other'];
const ethnicities = [
  'Black', 'East Asian', 'Indigenous', 'Latino or Hispanic', 'Middle Eastern or North African',
  'Pacific Islander', 'South Asian', 'Southeast Asian', 'White or Caucasian', 'Mixed or multiple ethnicities',
  'Other', 'Prefer not to say',
];

function ageFromBirthDate(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  const [year, month, day] = value.split('-').map(Number);
  const today = new Date();
  const birthdayPending = today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day);
  return today.getFullYear() - year - Number(birthdayPending);
}

function regionFromEthnicity(value: string) {
  if (['East Asian', 'Southeast Asian', 'South Asian'].includes(value)) return 'east';
  if (['White', 'Caucasian', 'White or Caucasian', 'Latino or Hispanic'].includes(value)) return 'west';
  return 'other';
}

function matchingOption(value: string | undefined, options: string[]) {
  return options.find((option) => option.toLowerCase() === value?.trim().toLowerCase()) ?? '';
}

function dayKey() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

async function request<T>(path: string, options: { token?: string; method?: string; data?: object; signal?: AbortSignal } = {}) {
  if (!apiUrl) throw new Error('Set the Stillpoint API URL to connect this app.');
  const { token, method = 'GET', data, signal } = options;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data) headers['Content-Type'] = 'application/json';
  const result = await fetch(apiUrl + '/api/' + path, { method, headers, body: data && JSON.stringify(data), signal });
  const payload = await result.json();
  if (!result.ok || payload.message) throw new Error(payload.message ?? 'The request failed. Try again.');
  return payload as T;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

function loadQuestionnaire(id: Assessment) {
  const cached = questionnaires.get(id);
  if (cached && cached.expires > Date.now()) return cached.promise;

  const promise = request<Definition>('survey/' + id).then((definition) => {
    const questions = definition.pages.flatMap((page) => page.questions);
    if (!questions.length || !definition.survey_id || !definition.survey_mode ||
      questions.some(({ question }) => !['number', 'single_select_dropdown'].includes(question.type))) {
      throw new Error('This questionnaire could not be loaded.');
    }
    return definition;
  }).catch((error) => {
    if (questionnaires.get(id)?.promise === promise) questionnaires.delete(id);
    throw error;
  });
  questionnaires.set(id, { promise, expires: Date.now() + 5 * 60_000 });
  return promise;
}

function Button({ label, onPress, secondary, disabled }: { label: string; onPress: () => void; secondary?: boolean; disabled?: boolean }) {
  const { t } = useCopy();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={[styles.button, secondary && styles.secondary, disabled && styles.disabled]}>
    <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{t(label) }</Text>
  </Pressable>;
}

function Input({ label, value, onChange, kind }: {
  label: string; value: string; onChange: (value: string) => void; kind?: 'number' | 'email' | 'password';
}) {
  const { t } = useCopy();
  return <View style={styles.field}>
    <Text style={styles.label}>{t(label) }</Text>
    <TextInput accessibilityLabel={t(label)} style={styles.input} value={value} onChangeText={onChange}
      autoCapitalize={kind === 'email' ? 'none' : 'sentences'} secureTextEntry={kind === 'password'}
      keyboardType={kind === 'email' ? 'email-address' : kind === 'number' ? 'number-pad' : 'default'} />
  </View>;
}

function Status({ text }: { text: string }) {
  const { t } = useCopy();
  return text ? <Text accessibilityLiveRegion="polite" style={styles.body}>{t(text) }</Text> : null;
}

function ProfileSelect({ label, value, options, onChange }: {
  label: string; value: string; options: string[]; onChange: (value: string) => void;
}) {
  const { t } = useCopy();
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.field}>
    <Text style={styles.label}>{t(label) }</Text>
    <Pressable style={styles.choice} accessibilityRole="button" accessibilityLabel={label + ': ' + (value || 'Optional')}
      accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>
      <Text style={styles.body}>{t(value || 'Select ' + label.toLowerCase() + ' (optional)')} ▾</Text>
    </Pressable>
    {expanded && ['', ...options].map((option) => <Pressable key={option} accessibilityRole="radio"
      accessibilityState={{ checked: option === value }} style={[styles.choice, option === value && styles.selected]}
      onPress={() => { onChange(option); setExpanded(false); }}>
      <Text style={styles.body}>{t(option || 'Leave blank')}</Text>
    </Pressable>)}
  </View>;
}

function AuthForm() {
  const { t } = useCopy();
  const signIn = useSignIn();
  const signUp = useSignUp();
  const [register, setRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [secret, setSecret] = useState('');
  const [step, setStep] = useState<'address' | 'code' | 'password' | 'second'>('address');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!signIn.isLoaded || !signUp.isLoaded) return;
    setBusy(true);
    setStatus('');
    try {
      if (register) {
        if (step === 'address') {
          await signUp.signUp.create({ emailAddress: email.trim() });
          await signUp.signUp.prepareEmailAddressVerification({ strategy: 'email_code' });
          setStep('code');
          return;
        }
        const result = await signUp.signUp.attemptEmailAddressVerification({ code: secret.trim() });
        if (result.status !== 'complete') throw new Error('This account needs additional information. Finish registration on the web, then sign in here.');
        await signUp.setActive({ session: result.createdSessionId });
        return;
      }

      const resource = signIn.signIn;
      const result = step === 'address' ? await resource.create({ identifier: email.trim() })
        : step === 'password' ? await resource.attemptFirstFactor({ strategy: 'password', password: secret })
        : step === 'second' ? await resource.attemptSecondFactor({ strategy: 'email_code', code: secret.trim() })
        : await resource.attemptFirstFactor({ strategy: 'email_code', code: secret.trim() });

      if (result.status === 'complete') {
        await signIn.setActive({ session: result.createdSessionId });
        return;
      }
      if (step === 'address') {
        const factor = result.supportedFirstFactors?.find((entry) => entry.strategy === 'email_code');
        if (factor?.strategy === 'email_code') {
          await resource.prepareFirstFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId });
          setStep('code');
          return;
        }
        if (result.supportedFirstFactors?.some((entry) => entry.strategy === 'password')) {
          setStep('password');
          return;
        }
      }
      const second = result.supportedSecondFactors?.find((entry) => entry.strategy === 'email_code');
      if (second?.strategy === 'email_code' && step !== 'second') {
        await resource.prepareSecondFactor({ strategy: 'email_code', emailAddressId: second.emailAddressId });
        setSecret('');
        setStep('second');
        return;
      }
      throw new Error('This sign-in method is unavailable here. Try again or manage your account on the web.');
    } catch (error) {
      setStatus(message(error));
    } finally {
      setBusy(false);
    }
  }

  return <View style={styles.card}>
    <Text style={styles.heading}>{t(register ? 'Create your account' : 'Sign in')}</Text>
    {step === 'address' ? <Input label="Email address" value={email} onChange={setEmail} kind="email" />
      : <Input label={step === 'password' ? 'Password' : 'Email verification code'} value={secret} onChange={setSecret}
          kind={step === 'password' ? 'password' : 'number'} />}
    <Button label={busy ? 'Please wait…' : 'Continue'} onPress={submit}
      disabled={busy || !signIn.isLoaded || !signUp.isLoaded || !(step === 'address' ? email.trim() : secret.trim())} />
    <Button secondary label={step !== 'address' ? 'Use another email' : register ? 'Already have an account? Sign in' : 'Create an account'}
      disabled={busy} onPress={() => {
        if (step === 'address') setRegister(!register);
        setStep('address');
        setSecret('');
        setStatus('');
      }} />
    <Status text={status} />
  </View>;
}

function Questionnaire({ id, profile, account, retake, open }: {
  id: Assessment; profile: Profile | null; account: Account; retake: () => void; open: (id: Assessment) => void;
}) {
  const { t, language } = useCopy();
  function displayQuestion(key: string, label: string) {
    const item = /^Q([0-9]+)A?$/.exec(key)?.[1];
    return language === 'zh-CN' && item ? items[item] ?? t(label) : t(label);
  }
  const [survey, setSurvey] = useState<Definition>();
  const [displayQuestions, setDisplayQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<{ score: number; probabilities?: number[]; severity?: number }>();
  const [explanation, setExplanation] = useState('');
  const [explanationStatus, setExplanationStatus] = useState('');
  const [explaining, setExplaining] = useState(false);
  const levels = ['Normal', 'Mild', 'Moderate', 'Severe', 'Extremely severe'];
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [started, setStarted] = useState(0);
  const assessment = [...moods, ...severityAssessments].find((item) => item.id === id)!;
  const severityAssessment = survey?.survey_id === 'dass'
    ? severityAssessments.find((item) => item.id.split('_')[0] === id.split('_')[0])
    : undefined;
  const questions = survey?.pages.flatMap((page) => page.questions) ?? [];
  const savedAnswers = new Map<string, string>();
  const age = ageFromBirthDate(profile?.date_of_birth) ?? profile?.age;
  for (const { question_id: key, question } of questions) {
    if (key === 'age' && question.type === 'number' && age != null &&
      Number.isInteger(age) && age >= (question.min ?? 0) &&
      age <= (question.max ?? Infinity)) {
      savedAnswers.set(key, String(age));
    }
    if (key === 'gender' || key === 'region') {
      const value = key === 'region' ? (profile?.ethnicity ? regionFromEthnicity(profile.ethnicity) : undefined)
        : profile?.gender.trim().toLowerCase();
      const choice = question.choices?.find(({ text }) => text.trim().toLowerCase() === value);
      if (choice) savedAnswers.set(key, choice.value);
    }
  }

  useEffect(() => {
    let active = true;
    setStatus('');
    loadQuestionnaire(id).then((definition) => {
      if (!active) return;
      setSurvey(definition);
      setDisplayQuestions(shuffleQuestions(definition.pages.flatMap((page) => page.questions)));
      setStarted(Date.now());
    }).catch((error) => { if (active) setStatus(message(error)); });
    return () => { active = false; };
  }, [id, retry]);

  async function submit() {
    if (!survey || busy) return;
    const entries: [string, string][] = [];
    for (const { question_id, question, question_text } of questions) {
      const value = savedAnswers.get(question_id) ?? answers[question_id]?.trim();
      if (!value || (question.type === 'number' && (!/^\d+$/.test(value) ||
          Number(value) < (question.min ?? 0) || Number(value) > (question.max ?? Infinity)))) {
        setStatus('Enter a valid answer for “' + question_text + '”.');
        return;
      }
      entries.push([question_id, value]);
    }
    setBusy(true);
    setStatus('');
    try {
      const data = Object.fromEntries(entries);
      const token = account.accountId ? await account.getToken() : undefined;
      if (account.accountId && !token) throw new Error('Your session could not be verified. Sign in again.');
      const { positive, results: probabilities, severity_level: severity } = await request<{
        positive: number; results: number[]; severity_level: number;
      }>('results', {
        token: token ?? undefined, method: 'POST', data: { survey: survey.survey_id, mode: survey.survey_mode, data, duration: (Date.now() - started) / 1000 },
      });
      const validProbability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
      if (survey.survey_id === 'dass_multiclass') {
        if (!Array.isArray(probabilities) || probabilities.length !== levels.length ||
          !probabilities.every(validProbability) || !Number.isInteger(severity) || !levels[severity]) {
          throw new Error('The survey service returned an unexpected result.');
        }
        const score = Math.min(1, probabilities.slice(2).reduce((sum, value) => sum + value, 0));
        setResult({ score, probabilities, severity });
      } else {
        if (!validProbability(positive)) throw new Error('The survey service returned an unexpected result.');
        setResult({ score: positive });
      }
    } catch (error) {
      setStatus(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function requestExplanation() {
    if (!result || explaining) return;
    setExplaining(true);
    setExplanationStatus('Preparing your explanation…');
    try {
      const token = await account.getToken();
      if (!token) throw new Error('Sign in to continue.');
      const { explanation: reply } = await request<{ explanation: string }>('account/result-explanation', {
        token, method: 'POST', data: {
          topic: id.split('_')[0], language,
          ...(result.probabilities ? { probabilities: result.probabilities } : { positive: result.score }),
        },
      });
      setExplanation(reply);
      setExplanationStatus('');
    } catch {
      setExplanationStatus('An AI explanation is unavailable right now. You can still use the guide above.');
    } finally {
      setExplaining(false);
    }
  }

  return <>
    <Text style={styles.title}>{t(assessment.title) }</Text>
    {result !== undefined ? <View style={styles.hero}>
      {result.severity !== undefined && <Text style={styles.label}>{language === 'zh-CN' ? '估计严重程度：' : 'Estimated severity: '}{t(levels[result.severity])}</Text>}
      <Text style={styles.body}>{result.probabilities ? t('Model likelihood of moderate or higher severity')
        : language === 'zh-CN' ? '模型估计为中度' + t(assessment.title) + '的概率'
          : 'Model likelihood of moderate ' + assessment.title.toLowerCase()}</Text>
      <Text style={styles.title}>{percent.format(result.score)}</Text>
      {result.probabilities?.map((value, index) =>
        <Text key={levels[index]} style={styles.body}>{t(levels[index])}: {percent.format(value)}</Text>)}
      <Text accessibilityRole="header" style={styles.heading}>{t("What your result means")}</Text>
      <Text style={styles.body}>{t(result.probabilities
        ? 'The estimated severity is the category the model rated most likely. The overall percentage adds the probabilities for moderate, severe, and extremely severe.'
        : 'The percentage is the model’s estimate of how likely your answers are to fall in the moderate screening category.')}</Text>
      {account.accountId && !explanation && <>
        <Text style={styles.body}>{t("Request an AI explanation using your score.")}</Text>
        <Button label="Explain my result" disabled={explaining} onPress={() => { void requestExplanation(); }} />
      </>}
      {explanation && <Text style={styles.body} accessibilityLiveRegion="polite">{explanation}</Text>}
      <Status text={explanationStatus} />
      <View style={styles.navActions}>
        <Button label="Retake questionnaire" onPress={retake} />
        {severityAssessment && <Button secondary label="Take severity questionnaire" onPress={() => open(severityAssessment.id)} />}
      </View>
      <Text style={styles.body}>{t("If these feelings affect your daily life, consider discussing them with a qualified healthcare professional.")}</Text>
    </View> : survey ? <>
      <Text style={styles.body}>{t("Answer based on how you felt over the past week. Submitting sends your answers to the survey service.")}</Text>
      {savedAnswers.size > 0 && <Text style={styles.body}>{t("Saved profile details will be included with your answers.")}</Text>}
      {displayQuestions.filter(({ question_id }) => !savedAnswers.has(question_id)).map(({ question_id, question_text, question }) =>
        question.type === 'number' ? <Input key={question_id} label={displayQuestion(question_id, question_text)} kind="number" value={answers[question_id] ?? ''}
          onChange={(value) => setAnswers((previous) => ({ ...previous, [question_id]: value }))} />
        : <View key={question_id} style={styles.card}>
          <Text style={styles.label}>{displayQuestion(question_id, question_text)}</Text>
          {question.choices?.map((choice, index) => <Pressable key={choice.value} accessibilityRole="radio"
            accessibilityState={{ checked: answers[question_id] === choice.value }}
            style={[styles.choice, answers[question_id] === choice.value && styles.selected]}
            onPress={() => setAnswers((previous) => ({ ...previous, [question_id]: choice.value }))}>
            <Text style={styles.body}>{language === 'zh-CN' && /^Q[0-9]+A?$/.test(question_id) ? choices[String(index)] ?? t(choice.text) : t(choice.text)}</Text>
          </Pressable>)}
        </View>)}
      <Button label={busy ? 'Calculating…' : 'See my result'} onPress={submit} disabled={busy} />
    </> : status ? <Button secondary label="Retry" onPress={() => setRetry(retry + 1)} /> : <ActivityIndicator />}
    <Status text={status} />
  </>;
}

function ChatComposer({ account, open }: { account: Account; open: (id: Assessment) => void }) {
  const { t, language } = useCopy();
  type Turn = { role: 'user' | 'assistant'; content: string; suggestion?: string | null };
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function send() {
    const content = draft.trim();
    if (!content || busy) return;
    setBusy(true);
    setStatus('Waiting for a reply…');
    const input: Turn[] = [...turns.slice(-6), { role: 'user', content }];
    try {
      const token = await account.getToken();
      if (!token) throw new Error('Sign in to send a message.');
      const { reply, suggestion } = await request<{ reply: string; suggestion: string | null }>('account/chat', {
        token, method: 'POST', data: { language, messages: input.map(({ role, content }) => ({ role, content })) },
      });
      setTurns([...turns, { role: 'user', content }, { role: 'assistant', content: reply, suggestion }]);
      setDraft((current) => current.trim() === content ? '' : current);
      setStatus('');
    } catch (error) {
      setStatus(message(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    {turns.map(({ role, content, suggestion }, index) => {
      const assessment = moods.find((item) => item.id === suggestion + '_moderate');
      return <View key={index} style={[styles.chatBubble, role === 'user' && styles.chatUser]}>
        <Text style={styles.label}>{role === 'user' ? t('You') : 'Stillpoint'}</Text>
        <Text style={styles.body}>{content}</Text>
        {assessment && assessment.id !== 'okay' && <Button secondary
          label={language === 'zh-CN' ? '开始填写' + t(assessment.title) + '问卷' : `Start ${assessment.title.toLowerCase()} questionnaire`} onPress={() => open(assessment.id as Assessment)} />}
      </View>;
    })}
    <View style={styles.chatCompose}>
      <TextInput accessibilityLabel={t('Your message')} placeholder={t('Write a message…')} multiline maxLength={1200}
        style={[styles.input, styles.chatInput]} value={draft} onChangeText={setDraft} />
      <Button label="Send" disabled={busy || !draft.trim()} onPress={() => { void send(); }} />
    </View>
    <Status text={status} />
  </>;
}

function Main({ account, canSignIn }: { account: Account; canSignIn: boolean }) {
  const { t, language } = useCopy();
  const selectLanguage = useContext(LanguageSetting);
  const [screen, setScreen] = useState<'loading' | 'home' | 'profile' | 'chat' | Assessment>('loading');
  const [attempt, setAttempt] = useState(0);
  const [onboarding, setOnboarding] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileRetry, setProfileRetry] = useState(0);
  const [mood, setMood] = useState<Mood>();
  const [savedProfile, setSavedProfile] = useState<Profile | null>();
  const [profile, setProfile] = useState({ name: '', birthDate: '', gender: '', ethnicity: '' });
  const [feelings, setFeelings] = useState<Feeling[]>([]);
  const [profileReady, setProfileReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const { accountId, getToken } = account;
  const skippedProfileKey = 'stillpoint-profile-skipped-' + (accountId ?? 'guest');

  useEffect(() => {
    if (screen !== 'home') return;
    for (const { id } of moods) {
      if (id !== 'okay') void loadQuestionnaire(id).catch(() => {});
    }
    for (const { id } of severityAssessments) void loadQuestionnaire(id).catch(() => {});
  }, [screen]);

  function go(next: typeof screen) {
    setScreen(next);
    setStatus('');
  }

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen === 'home' || screen === 'loading') return false;
      if (onboarding) return true;
      go('home');
      return true;
    });
    return () => subscription.remove();
  }, [screen, onboarding]);

  async function privateRequest<T>(path: string, method = 'GET', data?: object, signal?: AbortSignal) {
    const token = await getToken();
    if (!token) throw new Error('Sign in to access your account.');
    return request<T>('account/' + path, { token, method, data, signal });
  }

  useEffect(() => {
    const controller = new AbortController();
    setProfileError('');
    const load = accountId
      ? privateRequest<{ profile: Profile | null }>('profile', 'GET', undefined, controller.signal).then(({ profile }) => profile)
      : SecureStore.getItemAsync(guestProfileKey).then((value) => value ? JSON.parse(value) as Profile : null);
    void Promise.all([load, SecureStore.getItemAsync(skippedProfileKey).catch(() => null)]).then(([details, skipped]) => {
      if (controller.signal.aborted) return;
      setSavedProfile(details);
      const gender = matchingOption(details?.gender, genders);
      const storedEthnicity = details?.ethnicity;
      const ethnicity = storedEthnicity === 'White' || storedEthnicity === 'Caucasian'
        ? 'White or Caucasian' : matchingOption(storedEthnicity, ethnicities);
      setProfile({ name: details?.name ?? '', birthDate: details?.date_of_birth ?? '', gender, ethnicity });
      if ((details?.gender && !gender) || (storedEthnicity && !ethnicity)) {
        setStatus('Review your profile before saving. Some older values fall outside the available options.');
      }
      setProfileReady(true);
      setOnboarding(!details && !skipped);
      setScreen((current) => current === 'loading' ? (!details && !skipped ? 'profile' : 'home') : current);
    }).catch((error) => {
      if (controller.signal.aborted) return;
      setSavedProfile(null);
      setProfileError(message(error));
      setScreen((current) => current === 'loading' ? 'home' : current);
    });
    return () => controller.abort();
  }, [accountId, getToken, profileRetry, skippedProfileKey]);

  useEffect(() => {
    if (!accountId || screen !== 'profile') return;
    const controller = new AbortController();
    void privateRequest<{ feelings: Feeling[] }>('feelings', 'GET', undefined, controller.signal)
      .then((history) => { if (!controller.signal.aborted) setFeelings(history.feelings); })
      .catch((error) => { if (!controller.signal.aborted) setStatus(message(error)); });
    return () => controller.abort();
  }, [screen, accountId, getToken]);

  async function action(run: () => Promise<void>) {
    setBusy(true);
    setStatus('');
    try { await run(); }
    catch (error) { setStatus(message(error)); }
    finally { setBusy(false); }
  }

  function saveProfile() {
    void action(async () => {
      const birthDate = profile.birthDate.trim();
      const birthAge = ageFromBirthDate(birthDate);
      if (birthDate && (birthAge === null || birthAge < 16 || birthAge > 120)) {
        throw new Error('Enter a valid date of birth (YYYY-MM-DD) for an age between 16 and 120.');
      }
      const previousAge = savedProfile?.date_of_birth ? null : savedProfile?.age;
      const age = birthAge ?? (previousAge != null && previousAge >= 16 && previousAge <= 120 ? previousAge : null);
      const data = { age, gender: profile.gender, name: profile.name.trim(),
        date_of_birth: birthDate || (savedProfile?.date_of_birth ? null : undefined),
        ethnicity: profile.ethnicity === 'White or Caucasian' ? 'Caucasian' : profile.ethnicity };
      if (accountId) {
        const { profile: saved } = await privateRequest<{ profile: Profile }>('profile', 'PUT', data);
        setSavedProfile(saved);
      } else {
        await SecureStore.setItemAsync(guestProfileKey, JSON.stringify(data));
        setSavedProfile(data);
      }
      if (onboarding) {
        setOnboarding(false);
        go('home');
      } else setStatus('Profile saved.');
    });
  }

  const recommendations = moods.filter((item) => item.id !== 'okay');
  const ordered = mood?.title ? [mood, ...recommendations.filter((item) => item.id !== mood.id)] : recommendations;

  return <SafeAreaView style={styles.safe}>
    <View style={styles.nav}>
      <Text style={styles.brand}>✳ Stillpoint</Text>
      <Button secondary label={language === 'en' ? '简体中文' : 'English'}
        onPress={() => selectLanguage(language === 'en' ? 'zh-CN' : 'en')} />
      {!onboarding && screen !== 'loading' &&
        <View style={styles.navActions}>
          {screen === 'home' && <Button secondary label="Chat" onPress={() => go('chat')} />}
          <Button secondary label={screen === 'home' ? 'Profile' : 'Home'} onPress={() => go(screen === 'home' ? 'profile' : 'home')} />
        </View>}
    </View>
    <ScrollView key={screen} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      {screen === 'loading' ? <ActivityIndicator /> : screen === 'home' ? <>
        <View style={styles.hero}>
          <Text style={styles.title}>{t("Mental health screening")}</Text>
          <Text style={styles.body}>{t(productDescription) }</Text>
          <Text style={styles.heading}>{t("How are you feeling today?")}</Text>
          <Text style={styles.body}>{t("Choose what feels closest to get a questionnaire suggestion.")}</Text>
          {moods.map((item) => <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ checked: mood?.id === item.id }}
            style={[styles.choice, mood?.id === item.id && styles.selected]} onPress={() => { setMood(item); setStatus(''); }}>
            <Text style={styles.body}>{t(item.feeling) }</Text>
          </Pressable>)}
          {accountId && mood && <Button label="Save today’s feeling" disabled={busy} onPress={() => {
            void action(async () => {
              await privateRequest('feelings', 'PUT', { day: dayKey(), mood: mood.id });
              setStatus('Saved to your daily feelings.');
            });
          }} />}
          {!accountId && mood && canSignIn && <Button secondary label="Sign in to save daily feelings" onPress={() => go('profile')} />}
          <Status text={status} />
        </View>
        <Text style={styles.heading}>{t(mood?.title ? 'Suggested questionnaire' : 'Questionnaires')}</Text>
        {ordered.map((item) => <View key={item.id} style={styles.card}>
          <Text style={styles.heading}>{t(item.title) }</Text>
          <Button secondary label="Start questionnaire" onPress={() => go(item.id)} />
        </View>)}
        <Text style={styles.heading}>{t("Severity questionnaires")}</Text>
        {severityAssessments.map((item) => <View key={item.id} style={styles.card}>
          <Text style={styles.heading}>{t(item.title) }</Text>
          <Button secondary label="Start questionnaire" onPress={() => go(item.id)} />
        </View>)}
        <Text style={styles.body}>
          {t('Stillpoint helps you check in on anxiety, depression, and stress over the past week. Answer eight questions in a severity questionnaire to get an estimate from normal to extremely severe. The short forms build on the Long to Short research by')}{' '}
          <Text accessibilityRole="link" style={styles.researchLink} onPress={() => {
            void Linking.openURL('https://doi.org/10.3758/s13428-021-01771-7').catch(() => setStatus('Couldn’t open the paper. Try again.'));
          }}>Sun, Luo, and Lee (2022)</Text>.
        </Text>
        <Text style={styles.body}>{t("Model-based screening for self-reflection. A qualified healthcare professional can provide a diagnosis.")}</Text>
        <View style={styles.navActions}>
          {([['support', 'Support'], ['privacy', 'Privacy policy'], ['terms', 'Terms of use']] as const).map(([path, label]) =>
            <Button key={path} secondary label={label} onPress={() => {
              void Linking.openURL('https://www.stillpoint-ai.app/' + path + '?lang=' + language).catch(() => setStatus('Couldn’t open the page. Try again.'));
            }} />)}
        </View>
        <Text style={styles.body}>© 2026 Symbiosis AI Corp.</Text>
      </> : screen === 'chat' ? <>
        <Text style={styles.title}>{t("Chat")}</Text>
        {accountId ? <>
          <View style={styles.chatBubble}>
            <Text style={styles.body}>{t("Hi, I’m Stillpoint. I can help you find a short questionnaire about anxiety, depression, or stress.")}</Text>
            <Text style={styles.label}>{t("How are you feeling today?")}</Text>
          </View>
          <ChatComposer account={account} open={go} />
        </> : <Text style={styles.body}>{t("You need to be logged in to chat.")}</Text>}
      </> : screen === 'profile' ? <>
        <Text style={styles.title}>{t("Your profile")}</Text>
        {onboarding && <Text style={styles.body}>{t(productDescription)} {t('Save your date of birth, gender, and ethnicity to reuse compatible questionnaire answers.')}</Text>}
          {profileReady && <View style={styles.card}>
            <Input label="Name" value={profile.name} onChange={(name) => setProfile({ ...profile, name })} />
            <Input label="Date of birth (YYYY-MM-DD)" value={profile.birthDate} onChange={(birthDate) => setProfile({ ...profile, birthDate })} />
            <ProfileSelect label="Gender" value={profile.gender} options={genders} onChange={(gender) => setProfile({ ...profile, gender })} />
            <ProfileSelect label="Ethnicity" value={profile.ethnicity} options={ethnicities} onChange={(ethnicity) => setProfile({ ...profile, ethnicity })} />
            <Button label={onboarding ? 'Save and continue' : 'Save profile'} onPress={saveProfile} disabled={busy} />
          </View>}
          {onboarding && <Button secondary label="Continue without saving" disabled={busy} onPress={() => {
            void action(async () => {
              await SecureStore.setItemAsync(skippedProfileKey, '1');
              setOnboarding(false);
              go('home');
            });
          }} />}
          {profileError ? <>
            <Status text={profileError} />
            <Button secondary label="Retry loading profile" onPress={() => setProfileRetry((count) => count + 1)} />
          </> : !profileReady && <ActivityIndicator />}
        {!accountId ? canSignIn && <AuthForm /> : <>
          <Text style={styles.heading}>{t("Daily feelings")}</Text>
          {profileReady && feelings.length === 0 && <Text style={styles.body}>{t("Your saved feelings will appear here.")}</Text>}
          {feelings.map((entry) => <View key={entry.day} style={styles.card}>
            <Text style={styles.label}>{new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(entry.day))}</Text>
            <Text style={styles.body}>{t(moods.find((item) => item.id === entry.mood)?.feeling ?? '')}</Text>
            <Button secondary label="Delete entry" disabled={busy} onPress={() => {
              void action(async () => {
                await privateRequest('feelings', 'DELETE', { day: entry.day });
                setFeelings((previous) => previous.filter(({ day }) => day !== entry.day));
                setStatus('Entry deleted.');
              });
            }} />
          </View>)}
          <Button secondary label="Sign out" disabled={busy} onPress={() => { void action(async () => { await account.signOut?.(); }); }} />
        </>}
        <Status text={status} />
      </> : accountId && savedProfile === undefined ? <ActivityIndicator />
        : <Questionnaire key={screen + ':' + attempt} id={screen} profile={savedProfile ?? null}
          account={account} retake={() => setAttempt((current) => current + 1)} open={go} />}
    </ScrollView>
  </SafeAreaView>;
}

function AuthenticatedApp() {
  const { sessionId, getToken, isLoaded, signOut } = useAuth();
  if (!isLoaded) return <SafeAreaView style={styles.safe}><ActivityIndicator /></SafeAreaView>;
  return <Main key={sessionId ?? 'guest'} account={{ accountId: sessionId ?? null, getToken, signOut }} canSignIn />;
}

const guest: Account = { accountId: null, getToken: async () => null };
export default function App() {
  const [language, setLanguage] = useState<Language>('en');
  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync('stillpoint-language').then((saved) => {
      if (active && (saved === 'en' || saved === 'zh-CN')) setLanguage(saved);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  function selectLanguage(next: Language) {
    setLanguage(next);
    void SecureStore.setItemAsync('stillpoint-language', next).catch(() => {});
  }
  return <Locale.Provider value={language}><LanguageSetting.Provider value={selectLanguage}><SafeAreaProvider>
    {clerkKey ? <ClerkProvider publishableKey={clerkKey} tokenCache={tokenCache}><AuthenticatedApp /></ClerkProvider>
      : <Main account={guest} canSignIn={false} />}
  </SafeAreaProvider></LanguageSetting.Provider></Locale.Provider>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f5faff' },
  page: { padding: 18, gap: 16, maxWidth: 700, width: '100%', alignSelf: 'center' },
  nav: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 8 },
  navActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  researchLink: { color: '#235b87', textDecorationLine: 'underline' },
  chatBubble: { alignSelf: 'flex-start', maxWidth: '88%', gap: 8, backgroundColor: '#deeffc', borderRadius: 18, padding: 14, borderBottomLeftRadius: 5 },
  chatUser: { alignSelf: 'flex-end', backgroundColor: '#dceaff', borderBottomLeftRadius: 18, borderBottomRightRadius: 5 },
  chatCompose: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  chatInput: { flex: 1, minHeight: 48, maxHeight: 110 },
  brand: { color: '#235b87', fontSize: 23, fontWeight: '800' },
  hero: { gap: 12, padding: 20, borderRadius: 24, backgroundColor: '#deeffc' },
  card: { gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: '#d3e3ef', backgroundColor: 'white' },
  title: { color: '#192334', fontSize: 30, fontWeight: '700', letterSpacing: -.7 },
  heading: { color: '#192334', fontSize: 22, fontWeight: '700' },
  body: { color: '#192334', fontSize: 16, lineHeight: 23 },
  label: { color: '#192334', fontSize: 16, fontWeight: '600' },
  field: { gap: 6 },
  choice: { backgroundColor: '#f5faff', borderWidth: 1, borderColor: '#6c89a1', borderRadius: 12, padding: 11 },
  selected: { backgroundColor: '#c6e4fb', borderColor: '#235b87' },
  input: { fontSize: 16, color: '#192334', borderWidth: 1, borderColor: '#6c89a1', borderRadius: 10, padding: 11, backgroundColor: 'white' },
  button: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 11, borderRadius: 10, backgroundColor: '#235b87', alignSelf: 'flex-start', borderWidth: 1, borderColor: '#235b87' },
  buttonText: { color: 'white', fontSize: 15, fontWeight: '700' },
  secondary: { backgroundColor: '#f5faff' },
  secondaryText: { color: '#235b87' },
  disabled: { opacity: 0.5 },
});

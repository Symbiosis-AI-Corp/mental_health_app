const demographics = new Set(['age', 'gender', 'region']);

export function shuffleQuestions(questions) {
  const isDemographic = ({ question_id }) => demographics.has(question_id.toLowerCase());
  const screening = questions.filter((question) => !isDemographic(question));
  for (let index = screening.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [screening[index], screening[swap]] = [screening[swap], screening[index]];
  }
  let next = 0;
  return questions.map((question) => isDemographic(question) ? question : screening[next++]);
}

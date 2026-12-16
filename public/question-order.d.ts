export function shuffleQuestions<T extends { question_id: string }>(questions: readonly T[]): T[];

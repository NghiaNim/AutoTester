/** Three history exams of three essays each, typeset and then scanned: the PDFs carry only page images. */

export const ESSAY_COURSE = "HIST 240 — Twentieth-Century Europe";
export const ESSAY_MINUTES = 75;
export const ESSAY_TOTAL_POINTS = 60;
export const ESSAY_INSTRUCTIONS =
  "Answer all three essays in the space provided. Write in ink and use complete sentences. Support each argument with specific events, dates and people from lecture and the readings. No notes or books.";

export type EssayExam = {
  file: string;
  title: string;
  term: string;
  /** Two short essays (15 points, one page of lines each) then one long essay (30 points, two pages of lines). */
  short: [string, string];
  long: string;
};

export const ESSAY_EXAMS: EssayExam[] = [
  {
    file: "exam-1-origins-of-war.pdf",
    title: "Midterm Examination",
    term: "Fall term",
    short: [
      "Explain how the alliance system of 1879 to 1914 helped turn the assassination at Sarajevo into a continental war. Name at least two alliances or ententes and say what each promised its members.",
      "Describe the Schlieffen Plan and explain why it made a German declaration of war on France more likely once Russia mobilised.",
    ],
    long: "Historians still argue about which of the following mattered most in bringing about the First World War: imperial and naval rivalry, nationalism in the Balkans, or the rigid military timetables of 1914. Choose one as your main cause, define it carefully, and argue for it against the other two. Use at least four specific events or decisions as evidence.",
  },
  {
    file: "exam-2-interwar-europe.pdf",
    title: "Midterm Examination",
    term: "Spring term",
    short: [
      "Summarise the main terms of the Treaty of Versailles that affected Germany and explain why many Germans called it a dictated peace.",
      "Explain how the hyperinflation of 1923 damaged the standing of the Weimar Republic among the German middle class.",
    ],
    long: "The Weimar Republic lasted fourteen years and then gave way to the Nazi dictatorship. Argue whether the Republic was doomed from its founding or whether its collapse was avoidable until 1930. Consider the constitution, the economy, the political parties and the role of President Hindenburg, and use specific evidence from at least three of the four.",
  },
  {
    file: "exam-3-cold-war-europe.pdf",
    title: "Final Examination",
    term: "Fall term",
    short: [
      "Explain what the Marshall Plan offered Western Europe after 1947 and why the Soviet Union refused to let its satellite states take part.",
      "Describe the causes of the Berlin Blockade of 1948 to 1949 and how the Western allies responded.",
    ],
    long: "In the second half of the twentieth century Europe was divided by the Iron Curtain and then partly reunited through the European Economic Community and its successors. Discuss how far the Cold War division and the movement toward European integration were two sides of the same process. Refer to developments in both Western and Eastern Europe and to at least four specific events between 1945 and 1992.",
  },
];

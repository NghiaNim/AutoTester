/** Three one-page quizzes on human anatomy terms: matching, fill in the blank, true or false. */

export const FILL_COURSE = "ANAT 101 · Human Anatomy";
export const FILL_INSTRUCTIONS =
  "Answer every question on this sheet. In Part A write the letter of the matching definition on the line. In Part B write one word or short phrase in each blank. In Part C circle True or False. No notes.";
export const FILL_MINUTES = 25;
export const FILL_TOTAL_POINTS = 20;

export type FillQuiz = {
  file: string;
  title: string;
  term: string;
  /** Six terms and their six definitions, in the order of the answer key; the definitions are printed shuffled. */
  matching: { term: string; definition: string }[];
  fillIn: string[];
  trueFalse: string[];
};

export const FILL_QUIZZES: FillQuiz[] = [
  {
    file: "quiz-1-skeleton.pdf",
    title: "Quiz 1: The skeleton and joints",
    term: "Week 3",
    matching: [
      { term: "Femur", definition: "The thigh bone, the longest bone in the body" },
      { term: "Cranium", definition: "The bones that enclose and protect the brain" },
      { term: "Sternum", definition: "The flat breastbone at the front of the chest" },
      { term: "Patella", definition: "The kneecap, a small bone within a tendon" },
      { term: "Clavicle", definition: "The collarbone, linking the shoulder to the sternum" },
      { term: "Tibia", definition: "The shin bone, the larger bone of the lower leg" },
    ],
    fillIn: [
      "The adult human skeleton has ______ bones.",
      "Bones meet at a ______.",
      "Strong bands of connective tissue that join bone to bone are called ______.",
      "The ______ is the upper arm bone.",
      "Cartilage covers the ends of bones in a freely movable ______ joint.",
      "The spinal column is made up of bones called ______.",
      "Blood cells are made in the red ______ inside some bones.",
      "The ______ protect the heart and lungs.",
    ],
    trueFalse: [
      "The humerus is a bone of the lower leg.",
      "Ligaments connect muscle to bone.",
      "The hip is a ball-and-socket joint.",
      "The mandible is the only movable bone of the skull.",
      "Adults have more separate bones than newborn babies.",
      "The radius and ulna are bones of the forearm.",
    ],
  },
  {
    file: "quiz-2-muscles.pdf",
    title: "Quiz 2: Muscles and movement",
    term: "Week 6",
    matching: [
      { term: "Biceps brachii", definition: "Flexes the elbow on the front of the upper arm" },
      { term: "Deltoid", definition: "Rounds the shoulder and raises the arm" },
      { term: "Gluteus maximus", definition: "Extends the hip and forms the largest buttock muscle" },
      { term: "Diaphragm", definition: "The dome-shaped muscle below the lungs used in breathing" },
      { term: "Quadriceps", definition: "The four-part muscle on the front of the thigh" },
      { term: "Trapezius", definition: "The diamond-shaped muscle of the upper back and neck" },
    ],
    fillIn: [
      "A band of tissue that joins muscle to bone is a ______.",
      "Muscle cells shorten when they ______.",
      "The three types of muscle are skeletal, smooth and ______.",
      "The ______ tendon attaches the calf muscles to the heel bone.",
      "Muscles that work against each other, such as biceps and triceps, are called ______ pairs.",
      "Skeletal muscle is under ______ control, so we move it on purpose.",
      "The muscle on the back of the upper arm is the ______.",
      "A muscle that straightens a joint is called an ______.",
    ],
    trueFalse: [
      "Smooth muscle is found in the walls of the stomach.",
      "Skeletal muscle is striped under a microscope.",
      "The triceps flexes the elbow.",
      "Cardiac muscle is found only in the heart.",
      "Tendons join one bone to another.",
      "The masseter is a muscle used in chewing.",
    ],
  },
  {
    file: "quiz-3-circulation.pdf",
    title: "Quiz 3: The heart and circulation",
    term: "Week 9",
    matching: [
      { term: "Aorta", definition: "The largest artery, carrying blood from the left ventricle" },
      { term: "Atrium", definition: "An upper chamber of the heart that receives blood" },
      { term: "Capillary", definition: "A tiny vessel where gases and nutrients are exchanged" },
      { term: "Vein", definition: "A vessel that carries blood back toward the heart" },
      { term: "Valve", definition: "A flap that keeps blood flowing in one direction" },
      { term: "Plasma", definition: "The pale liquid part of the blood" },
    ],
    fillIn: [
      "The human heart has ______ chambers.",
      "Red blood cells carry oxygen using a protein called ______.",
      "Blood leaves the heart through vessels called ______.",
      "The ______ ventricle pumps blood to the lungs.",
      "Blood pressure is measured with a ______.",
      "The heart muscle itself is fed by the ______ arteries.",
      "Cells that help blood to clot are called ______.",
      "One complete trip of blood around the body is called the ______ circuit.",
    ],
    trueFalse: [
      "Arteries carry blood away from the heart.",
      "The right side of the heart pumps blood to the whole body.",
      "Veins have valves that stop blood flowing backward.",
      "White blood cells carry most of the oxygen in blood.",
      "The pulmonary vein carries oxygen-rich blood.",
      "An adult heart beats about 70 times a minute at rest.",
    ],
  },
];

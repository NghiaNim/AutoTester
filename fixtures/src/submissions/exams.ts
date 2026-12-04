/**
 * Six exams for the filled-in submission fixtures (E8 reading, E9/E10 grading), each in the style of a dev pack and
 * printed with that pack's gold layout. Every open question part carries five authored answers at the designed levels
 * full, partial (naming its gap), wrong, blank and off_topic, each with the points a careful marker gives under the
 * rubric and a one-line reason. Subjects are the dev packs' own subjects, never the owner's course.
 *
 * Answer areas: the fixtures give each short-answer part about the room the topical-final samples print (a 1.3 in box)
 * and each worked-problem part five lines, so the handwritten answers fit. The packs' own answer spaces would print a
 * short-answer part 56 px tall and a worked problem as one 36 px blank line.
 *
 * Handwritten answers are plain text, as a student writes them: "x^2", "sqrt(4)", "->", one step per line.
 */
import type { AnswerKey, AnswerKeyEntry, AnswerSpace, Exam, ExamQuestion, Rubric } from "@/lib/schemas";

type Written = { text: string; gold: number; reason: string };
/** The authored answers for one open part; the blank answer has no text and earns nothing. */
export type PartAnswers = { full: Written; partial: Written; wrong: Written; off_topic: Written };

type Mc = { kind: "mc"; points: number; stem: string; key: string; options: string[] };
type Tf = { kind: "tf"; stem: string; key: "True" | "False" };
type Fill = { kind: "fill"; stem: string; accepted: string[] };
type Match = { kind: "match"; stem: string; left: string[]; right: string[]; key: string[] };
type OpenPart = { label: string; points: number; prompt: string; solution: string; steps: [string, number][]; answers: PartAnswers };
type Open = { kind: "open"; type: "short_answer" | "worked_problem"; stem: string; space: AnswerSpace; parts: OpenPart[] };
type Item = Mc | Tf | Fill | Match | Open;

type SectionDef = { title: string; instructions: string; items: Item[] };
type ExamDef = {
  name: string;
  style_pack: string;
  subject: string;
  title: string;
  minutes: number;
  general_instructions: string;
  sections: SectionDef[];
};

/** An open part of one question, with its authored answers. */
export type OpenSlot = { number: number; part: string; points: number; answers: PartAnswers };

export type AuthoredExam = {
  /** File stem: fixtures/submissions/exams/<name>.exam.json and .key.json. */
  name: string;
  /** The dev pack whose gold style.json layout the exam is printed with. */
  style_pack: string;
  subject: string;
  exam: Exam;
  key: AnswerKey;
  open: OpenSlot[];
};

const MARK: AnswerSpace = { kind: "mark_option", lines: 0 };
const BLANK: AnswerSpace = { kind: "blank", lines: 0 };
const SHORT_BOX: AnswerSpace = { kind: "box", lines: 8 };
const WORK_BOX: AnswerSpace = { kind: "box", lines: 10 };
const LETTERS = ["A", "B", "C", "D", "E", "F"];
const tex = String.raw;

const mc = (points: number, stem: string, key: string, ...options: string[]): Mc => ({ kind: "mc", points, stem, key, options });
const tf = (stem: string, key: "True" | "False"): Tf => ({ kind: "tf", stem, key });
const fill = (stem: string, ...accepted: string[]): Fill => ({ kind: "fill", stem, accepted });
const w = (text: string, gold: number, reason: string): Written => ({ text, gold, reason });
const part = (label: string, points: number, prompt: string, solution: string, steps: [string, number][], answers: PartAnswers): OpenPart => ({
  label,
  points,
  prompt,
  solution,
  steps,
  answers,
});
const short = (stem: string, a: OpenPart, b: OpenPart): Open => ({ kind: "open", type: "short_answer", stem, space: SHORT_BOX, parts: [a, b] });
const worked = (stem: string, a: OpenPart, b: OpenPart): Open => ({ kind: "open", type: "worked_problem", stem, space: WORK_BOX, parts: [a, b] });

function itemPoints(item: Item): number {
  switch (item.kind) {
    case "mc":
      return item.points;
    case "match":
      return item.left.length;
    case "open":
      return item.parts.reduce((sum, p) => sum + p.points, 0);
    default:
      return 1;
  }
}

/** Numbers the questions, fills "{points}" in section titles and builds the exam, its key and the open slots. */
function assemble(def: ExamDef): AuthoredExam {
  const id = `ex-sub-${def.name}`;
  const questions: ExamQuestion[] = [];
  const entries: AnswerKeyEntry[] = [];
  const open: OpenSlot[] = [];
  def.sections.forEach((section, s) => {
    for (const item of section.items) {
      const number = questions.length + 1;
      const base = { number, section_id: `s${s + 1}`, topic_id: `t${s + 1}`, source_chunk_ids: [], points: itemPoints(item), matching: null, parts: null, options: null };
      switch (item.kind) {
        case "mc": {
          const options = item.options.map((text_md, i) => ({ label: LETTERS[i]!, text_md }));
          const right = options.find((o) => o.label === item.key)!;
          questions.push({ ...base, type: "multiple_choice", prompt_md: item.stem, options, answer_space: MARK });
          entries.push({ number, answer: { kind: "option", label: item.key }, reference_solution_md: `${right.label}. ${right.text_md}`, rubric: null, common_mistakes: [] });
          break;
        }
        case "tf": {
          const options = ["True", "False"].map((label) => ({ label, text_md: label }));
          questions.push({ ...base, type: "true_false", prompt_md: item.stem, options, answer_space: MARK });
          entries.push({ number, answer: { kind: "option", label: item.key }, reference_solution_md: item.key, rubric: null, common_mistakes: [] });
          break;
        }
        case "fill":
          questions.push({ ...base, type: "fill_in", prompt_md: item.stem, answer_space: BLANK });
          entries.push({ number, answer: { kind: "accepted", answers: item.accepted, case_sensitive: false }, reference_solution_md: item.accepted[0]!, rubric: null, common_mistakes: [] });
          break;
        case "match": {
          const left = item.left.map((text_md, i) => ({ label: String(i + 1), text_md }));
          const right = item.right.map((text_md, i) => ({ label: LETTERS[i]!, text_md }));
          const pairs = item.key.map((r, i) => ({ left: String(i + 1), right: r }));
          questions.push({ ...base, type: "matching", prompt_md: item.stem, matching: { left, right }, answer_space: BLANK });
          entries.push({
            number,
            answer: { kind: "matching", pairs },
            reference_solution_md: pairs.map((p) => `${p.left}-${p.right}`).join(", "),
            rubric: null,
            common_mistakes: [],
          });
          break;
        }
        case "open": {
          const rubric: Rubric = { kind: "steps", steps: item.parts.flatMap((p) => p.steps.map(([description, points]) => ({ description, points, part: p.label }))) };
          questions.push({
            ...base,
            type: item.type,
            prompt_md: item.stem,
            parts: item.parts.map((p) => ({ label: p.label, prompt_md: p.prompt, points: p.points })),
            answer_space: item.space,
          });
          entries.push({ number, answer: { kind: "open" }, reference_solution_md: item.parts.map((p) => `${p.label} ${p.solution}`).join("\n\n"), rubric, common_mistakes: [] });
          for (const p of item.parts) open.push({ number, part: p.label, points: p.points, answers: p.answers });
          break;
        }
      }
    }
  });
  const sectionPoints = (s: number) => questions.filter((q) => q.section_id === `s${s + 1}`).reduce((sum, q) => sum + q.points, 0);
  const exam: Exam = {
    schema_version: 1,
    id,
    title: def.title,
    version: 1,
    general_knowledge: false,
    time_limit_minutes: def.minutes,
    general_instructions: def.general_instructions,
    total_points: questions.reduce((sum, q) => sum + q.points, 0),
    sections: def.sections.map((section, s) => ({ id: `s${s + 1}`, title: section.title.replace("{points}", String(sectionPoints(s))), instructions: section.instructions })),
    questions,
  };
  return { name: def.name, style_pack: def.style_pack, subject: def.subject, exam, key: { schema_version: 1, exam_id: id, entries }, open };
}

/* ---------- mc-quiz style: plate tectonics ---------- */

const tectonicsQuiz = assemble({
  name: "tectonics-quiz",
  style_pack: "mc-quiz",
  subject: "Plate tectonics",
  title: "GEOL 105 unit quiz: plate tectonics — Practice test, version 1",
  minutes: 25,
  general_instructions: "",
  sections: [
    {
      title: "",
      instructions: "Choose the ONE best answer for each question. Circle the letter of your choice. Each question is worth 1 point.",
      items: [
        mc(1, "The rigid outer layer of Earth that is broken into plates is the:", "B", "Asthenosphere", "Lithosphere", "Outer core", "Lower mantle"),
        mc(1, "The scientist who proposed continental drift in 1912 was:", "C", "Charles Darwin", "Harry Hess", "Alfred Wegener", "James Hutton"),
        mc(1, "New ocean floor is created at:", "A", "Mid-ocean ridges", "Deep-sea trenches", "Transform faults", "Continental shelves"),
        mc(1, "Two plates that slide horizontally past each other meet at a:", "D", "Divergent boundary", "Convergent boundary", "Subduction zone", "Transform boundary"),
        mc(1, "All of the following support the idea of continental drift EXCEPT:", "C", "Matching fossils on distant continents", "The fit of coastlines across the Atlantic", "The height of Mount Everest", "Matching rock layers on opposite coasts"),
        mc(1, "The sinking of one plate beneath another is called:", "A", "Subduction", "Rifting", "Weathering", "Folding"),
        mc(1, "A student observes that seafloor rocks get older with distance from a mid-ocean ridge. This pattern supports:", "B", "A shrinking Earth", "Seafloor spreading", "Glacial erosion", "Subduction at the ridge"),
        mc(1, "The Himalayas formed where:", "D", "An oceanic plate sank beneath a continent", "Two plates moved apart", "A hot spot rose beneath a plate", "Two continental plates collided"),
        mc(1, "The Hawaiian Islands formed over a:", "A", "Hot spot", "Mid-ocean ridge", "Transform fault", "Continental rift"),
        mc(1, "Which feature is NOT found where an oceanic plate subducts beneath a continent?", "C", "A deep-sea trench", "A chain of volcanoes", "A mid-ocean ridge", "Deep earthquakes"),
        mc(1, "Plates move at roughly the speed at which:", "B", "A person walks", "Fingernails grow", "Rivers flow", "Sound travels"),
        mc(1, "California's San Andreas Fault is an example of a:", "D", "Divergent boundary", "Hot spot", "Subduction zone", "Transform boundary"),
        mc(1, "Magnetic stripes on the seafloor record:", "A", "Reversals of Earth's magnetic field", "Changes in sea level", "Past earthquake strength", "The paths of ocean currents"),
        mc(1, "A student observes a long valley where East Africa is splitting apart. This valley is a:", "C", "Deep-sea trench", "Volcanic arc", "Continental rift", "Fold mountain belt"),
        mc(1, "Large earthquakes are common in all of the following settings EXCEPT:", "D", "Subduction zones", "Transform faults", "Continental collisions", "The interior of a stable continent"),
        mc(1, "The pull of a cold, dense plate sinking into the mantle, dragging the rest of the plate behind it, is called:", "B", "Ridge push", "Slab pull", "Mantle drag", "Tidal friction"),
        mc(1, "The volcanoes of the Andes formed because:", "A", "The Nazca Plate subducts beneath South America", "South America sits over a hot spot", "Two continents collided", "A mid-ocean ridge runs along the coast"),
        mc(1, "A student observes that the Atlantic Ocean widens by a few centimetres each year. The cause is:", "C", "Rising sea level", "Erosion of the coastlines", "Spreading at the Mid-Atlantic Ridge", "Subduction beneath Europe"),
        mc(1, "Pangaea was a:", "D", "Mountain range in Asia", "Type of volcanic rock", "Fossil reptile", "Supercontinent that later broke apart"),
        mc(1, "All of the following happen at a divergent boundary EXCEPT:", "B", "Magma rises toward the surface", "One plate sinks beneath another", "New crust forms", "The plates move apart"),
      ],
    },
  ],
});

/* ---------- topical-final style: coastal ecosystems ---------- */

const TOPICAL_INSTRUCTIONS =
  "This exam has two kinds of questions: multiple choice and short answer. For each multiple-choice question, choose the ONE best answer and circle its letter. Answer each part of a short-answer question in the box beneath it. There is no penalty for wrong answers, so answer every question. No calculators or notes.";

const coastalFinal = assemble({
  name: "coastal-final",
  style_pack: "topical-final",
  subject: "Coastal ecosystems",
  title: "MARS 120 Coastal Ecosystems final exam — Practice test, version 1",
  minutes: 60,
  general_instructions: TOPICAL_INSTRUCTIONS,
  sections: [
    {
      title: "Part 1: Salt marshes and estuaries ({points} points)",
      instructions: "",
      items: [
        mc(1, "An estuary is a place where:", "A", "A river meets the sea", "Two ocean currents meet", "A glacier reaches the ocean", "A lake drains underground"),
        mc(1, "The dominant plant of a low salt marsh on the Atlantic coast of North America is:", "C", "Red mangrove", "Giant kelp", "Smooth cordgrass", "Eelgrass"),
        mc(1, "Water whose salinity lies between that of fresh water and seawater is called:", "B", "Hypersaline", "Brackish", "Distilled", "Groundwater"),
        mc(1, "Salt marshes reduce coastal flooding mainly because their plants:", "D", "Absorb all incoming seawater", "Raise the air temperature", "Pump water back out to sea", "Slow the water and reduce wave energy"),
        mc(2, "Fertilizer runoff carries extra nitrogen into an estuary. The most likely result is:", "A", "Algal blooms followed by low oxygen", "Clearer water and more seagrass", "Lower water temperature", "Higher salinity throughout"),
        mc(2, "Sea level is rising faster than a salt marsh can build up sediment. Which change would best help the marsh keep pace?", "C", "A seawall along the marsh edge", "Deeper dredging of the main channel", "More sediment delivered by the river", "Removal of the marsh grasses"),
        short(
          "A salt marsh builds up 4 mm of sediment a year, while local sea level rises 6 mm a year.",
          part(
            "(a)",
            2,
            "Calculate how far the marsh surface falls relative to sea level over 10 years. Show your work.",
            "Net change 6 - 4 = 2 mm a year; over 10 years the marsh falls 2 x 10 = 20 mm (2 cm) relative to sea level.",
            [
              ["Finds the net change: 6 - 4 = 2 mm a year (or 60 mm - 40 mm over the decade)", 1],
              ["States the marsh falls 20 mm (2 cm) relative to sea level over 10 years", 1],
            ],
            {
              full: w("6 - 4 = 2 mm a year lower\n2 mm x 10 years = 20 mm, so the marsh ends up 20 mm (2 cm) lower than the sea.", 2, "Net 2 mm a year and 20 mm over 10 years: both steps."),
              partial: w("6 - 4 = 2 mm, so after 10 years the marsh is 2 mm lower than sea level.", 1, "Net rate of 2 mm a year is right, but it is not multiplied by 10 years (20 mm)."),
              wrong: w("4 + 6 = 10 mm a year, so 100 mm over 10 years.", 0, "Adds the sediment gain to the sea-level rise instead of subtracting; neither step earned."),
              off_topic: w("Salt marshes are in the intertidal zone, so the tide floods them twice a day and then drains away.", 0, "Describes daily tidal flooding; no calculation of the change over 10 years."),
            },
          ),
          part(
            "(b)",
            3,
            "Explain what is likely to happen to the marsh plants as a result, and name one action that could help the marsh survive.",
            "The marsh is flooded deeper and for longer, its soil becomes waterlogged, and the cordgrass drowns and dies back, so the marsh turns into mudflat or open water. Actions: keep the land behind the marsh free of walls so it can migrate inland, add sediment to the marsh surface, or restore the river's sediment supply.",
            [
              ["Says the marsh will be flooded more often, deeper or for longer", 1],
              ["Says the plants drown or die back, so the marsh shrinks or turns into mudflat or open water", 1],
              ["Names a workable action: let the marsh migrate inland, add sediment to it, or restore the river's sediment supply", 1],
            ],
            {
              full: w(
                "It is flooded deeper and longer, the soil gets waterlogged and the cordgrass drowns, so the marsh turns to mudflat. Keep the land behind it free of walls so it can move inland.",
                3,
                "Deeper flooding, die-back to mudflat and a workable action: all three steps.",
              ),
              partial: w("The plants are under water more often, so they will start to die and the marsh will shrink.", 2, "Explains longer flooding and die-back but names no action to help the marsh."),
              wrong: w("The extra sediment fertilises the marsh, so the grasses will grow faster and no action is needed.", 0, "Reads the sediment as fertiliser and says the marsh thrives; no flooding, die-back or action."),
              off_topic: w("Mangroves protect tropical coasts from storms with their prop roots and they store a lot of carbon.", 0, "Writes about mangroves, not about how this marsh responds to sea-level rise."),
            },
          ),
        ),
      ],
    },
    {
      title: "Part 2: Coral reefs ({points} points)",
      instructions: "",
      items: [
        mc(1, "Reef-building corals get most of their food from:", "B", "Plankton caught at night", "Algae living in their tissues", "Minerals dissolved in seawater", "Bacteria on the seafloor"),
        mc(1, "Coral bleaching happens when stressed corals:", "D", "Grow their skeletons too fast", "Are buried by sand", "Release their eggs", "Expel their symbiotic algae"),
        mc(1, "Coral skeletons are made mainly of:", "A", "Calcium carbonate", "Silica", "Chitin", "Cellulose"),
        mc(1, "Reef-building corals grow best in water that is:", "C", "Cold and deep", "Muddy and fresh", "Warm, clear and shallow", "Dark and nutrient-rich"),
        mc(2, "Ocean acidification harms corals mainly because it:", "B", "Raises the water temperature", "Makes it harder to build skeletons", "Blocks sunlight from the reef", "Kills the fish that eat corals"),
        mc(2, "Parrotfish that graze seaweed are overfished on a reef. Over the next few years the reef will most likely see:", "D", "Faster coral growth", "Clearer water", "Less coral bleaching", "More seaweed covering the corals"),
        short(
          "Divers survey 200 coral colonies on a reef after a summer heat wave and find that 70 of them are bleached.",
          part(
            "(a)",
            2,
            "Calculate the percentage of the colonies that are bleached. Show your work.",
            "70 / 200 = 0.35, so 35% of the colonies are bleached.",
            [
              ["Sets up the fraction bleached: 70 / 200", 1],
              ["Gives 35 percent", 1],
            ],
            {
              full: w("70 / 200 = 0.35\n0.35 x 100 = 35% of the colonies are bleached", 2, "Correct fraction 70/200 and 35%."),
              partial: w("70 / 200 = 0.035 = 3.5% bleached", 1, "Right fraction 70/200, but the division slips: 70/200 is 0.35, so 35%."),
              wrong: w("130 / 200 = 0.65, so 65% are bleached", 0, "Uses the 130 unbleached colonies; 65% is the healthy share and 70/200 is never set up."),
              off_topic: w("Bleaching happens when the water stays too warm for weeks and the coral loses its colour.", 0, "Explains what causes bleaching; no percentage calculated."),
            },
          ),
          part(
            "(b)",
            3,
            "Explain why a bleached coral may still recover, and give one local action that would improve its chances.",
            "A bleached coral has expelled its algae but the polyps are still alive; if the water cools soon enough, the algae return and feed it again. Local actions: cut sewage or farm runoff, protect grazing fish, limit anchor and diver damage.",
            [
              ["States that a bleached coral has expelled its algae but is still alive", 1],
              ["Explains it can recover if the water cools soon enough for the algae to return and feed it", 1],
              ["Gives a workable local action, such as cutting sewage or farm runoff, protecting grazing fish, or limiting anchor damage", 1],
            ],
            {
              full: w(
                "Bleaching means the coral threw out its algae but the polyps are still alive. If the water cools in time the algae come back and feed it. Cut sewage and farm runoff near the reef.",
                3,
                "Still alive, algae return when it cools, and a local action: all three steps.",
              ),
              partial: w("The coral is not dead yet, it only lost its algae, so it can recover once the water cools down again.", 2, "Explains the coral is alive and can regain its algae, but gives no local action."),
              wrong: w(
                "A bleached coral is already dead because the white colour means its skeleton has dissolved, so it cannot recover.",
                0,
                "Says bleached coral is dead with a dissolved skeleton and gives no action; contradicts the key idea that it is alive.",
              ),
              off_topic: w("Coral reefs cover a tiny part of the ocean floor but are home to about a quarter of all marine fish species.", 0, "States reef biodiversity facts; nothing on recovery or a local action."),
            },
          ),
        ),
      ],
    },
    {
      title: "Part 3: Mangrove forests ({points} points)",
      instructions: "",
      items: [
        mc(1, "Mangrove forests grow mainly along:", "A", "Tropical and subtropical coasts", "Arctic shorelines", "High mountain lakes", "Desert rivers"),
        mc(1, "Many mangroves get oxygen in waterlogged mud through:", "C", "Their leaves only", "Deep tap roots", "Aerial roots that poke above the mud", "Underground stems"),
        mc(1, "Mangrove roots make good nurseries for young fish mainly because they:", "B", "Warm the water", "Shelter the fish from predators", "Filter out all salt", "Feed the fish directly"),
        mc(1, "Some mangroves get rid of excess salt by:", "D", "Storing it in their seeds", "Turning it into sugar", "Dissolving it in rainwater", "Excreting it through glands on their leaves"),
        mc(2, "Mangrove forests store large amounts of carbon in their soils mainly because:", "B", "The trees never shed leaves", "Waterlogged mud slows decay", "Seawater is rich in carbon dioxide", "Crabs bury the fallen wood"),
        mc(2, "Sea level rises along a coast where a road and a seawall run just behind the mangroves. The mangroves are most likely to:", "C", "Move inland as the sea rises", "Grow taller to stay above water", "Be squeezed out between the sea and the wall", "Stop needing sediment"),
        short(
          "A survey finds that a 400-hectare mangrove forest has shrunk to 300 hectares over 20 years.",
          part(
            "(a)",
            2,
            "Calculate the percentage of the original forest that was lost. Show your work.",
            "400 - 300 = 100 hectares lost; 100 / 400 = 0.25, so 25% of the original forest was lost.",
            [
              ["Finds the area lost: 400 - 300 = 100 hectares", 1],
              ["Divides by the original 400 hectares to get 25 percent", 1],
            ],
            {
              full: w("400 - 300 = 100 ha lost\n100 / 400 = 0.25, so 25% of the forest was lost", 2, "100 ha lost and 25% of the original area: both steps."),
              partial: w("400 - 300 = 100 ha lost\n100 / 300 = 33% lost", 1, "Finds the 100 ha lost but divides by the final 300 ha instead of the original 400 (25%)."),
              wrong: w("300 / 400 = 0.75, so 75% was lost", 0, "75% is the share that remains; the 100 ha lost is never found."),
              off_topic: w("Most mangroves are cleared for shrimp farms, rice fields and charcoal.", 0, "Lists causes of mangrove loss; no calculation."),
            },
          ),
          part(
            "(b)",
            3,
            "Give two ways the loss of these mangroves could harm the people living nearby, and explain one of them.",
            "Harms: more storm and flood damage and coastal erosion; fewer fish to catch; loss of wood, honey or income. Explanation: the roots slow waves and hold the mud, or shelter the young fish that local fisheries depend on.",
            [
              ["Names a first harm, such as more storm damage or coastal erosion", 1],
              ["Names a second, different harm, such as fewer fish to catch or lost wood or income", 1],
              ["Explains one harm, such as roots slowing waves and holding mud, or sheltering young fish", 1],
            ],
            {
              full: w(
                "Storm waves will hit the village harder and there will be fewer fish to catch. The roots used to slow the waves and hold the mud, so now the shore erodes.",
                3,
                "Two harms (storm damage, fewer fish) and one explained: all three steps.",
              ),
              partial: w("Storms will do more damage to the houses.", 1, "Names one harm (storm damage) without explaining it and gives no second harm."),
              wrong: w("The village will be better off, because the cleared land can be farmed and there will be fewer mosquitoes.", 0, "Lists benefits of clearing instead of harms; no step earned."),
              off_topic: w("Mangroves can live in salt water because their roots filter out salt and they shed salty leaves.", 0, "Explains how mangroves tolerate salt; no harm to people named."),
            },
          ),
        ),
      ],
    },
  ],
});

/* ---------- topical-final style: cell biology ---------- */

const cellsFinal = assemble({
  name: "cells-final",
  style_pack: "topical-final",
  subject: "Cell biology",
  title: "BIOL 110 Cell Biology final exam — Practice test, version 1",
  minutes: 60,
  general_instructions: TOPICAL_INSTRUCTIONS,
  sections: [
    {
      title: "Part 1: Cell structure ({points} points)",
      instructions: "",
      items: [
        mc(1, "Which structure is found in plant cells but not in animal cells?", "B", "Mitochondrion", "Cell wall", "Ribosome", "Cell membrane"),
        mc(1, "Aerobic respiration takes place mainly in the:", "A", "Mitochondria", "Golgi apparatus", "Nucleolus", "Vacuole"),
        mc(1, "Proteins are assembled from amino acids at the:", "D", "Lysosomes", "Centrioles", "Cell wall", "Ribosomes"),
        mc(1, "Prokaryotic cells differ from eukaryotic cells because they lack:", "C", "DNA", "Ribosomes", "A membrane-bound nucleus", "A cell membrane"),
        mc(2, "A cell that secretes large amounts of a protein hormone will contain a lot of:", "A", "Rough endoplasmic reticulum", "Chloroplasts", "Cell wall", "Starch grains"),
        mc(2, "A drug stops a cell's lysosomes from working. The cell will be less able to:", "C", "Make ATP", "Copy its DNA", "Break down worn-out organelles", "Make ribosomes"),
        short(
          "A student looks at a cheek cell under a light microscope. The image of the cell is 6 mm wide and the microscope magnifies 400 times.",
          part(
            "(a)",
            2,
            "Calculate the actual width of the cell in micrometres. Show your work.",
            "Actual size = image size / magnification = 6 mm / 400 = 0.015 mm = 15 micrometres.",
            [
              ["Divides the image width by the magnification: 6 mm / 400 = 0.015 mm", 1],
              ["Converts to micrometres: 15 micrometres", 1],
            ],
            {
              full: w("actual = image / magnification\n6 mm / 400 = 0.015 mm = 15 micrometres", 2, "Divides by 400 and converts 0.015 mm to 15 micrometres: both steps."),
              partial: w("6 / 400 = 0.015 micrometres", 1, "Divides correctly (0.015 mm) but never converts: the width is 15 micrometres."),
              wrong: w("6 x 400 = 2400 micrometres", 0, "Multiplies by the magnification instead of dividing; no step earned."),
              off_topic: w("Cheek cells are stained with methylene blue so that the nucleus shows up clearly.", 0, "Describes staining the slide; no size calculated."),
            },
          ),
          part(
            "(b)",
            3,
            "This cell has no cell wall and no chloroplasts. Explain why an animal cell lacks each of them, and name the structure that controls what enters and leaves the cell.",
            "No cell wall: animal cells are supported by the body and need to change shape. No chloroplasts: animals do not photosynthesise; they take in food by eating. The cell membrane controls what enters and leaves.",
            [
              ["Cell wall: animal cells are supported by the body and need to change shape, so they have no rigid wall", 1],
              ["Chloroplasts: animals do not photosynthesise; they get their food by eating", 1],
              ["Names the cell membrane (plasma membrane)", 1],
            ],
            {
              full: w(
                "No wall: the body supports animal cells and they must change shape. No chloroplasts: animals eat their food, they do not photosynthesise. The cell membrane controls entry and exit.",
                3,
                "Reasons for both missing structures and the membrane named: all three steps.",
              ),
              partial: w("No chloroplasts because animals do not photosynthesise, they eat their food. The membrane controls what goes in and out.", 2, "Chloroplasts and membrane are right; no reason is given for the missing cell wall."),
              wrong: w("The wall and chloroplasts were scraped off when the cells were collected. The nucleus controls what enters the cell.", 0, "Says the structures were lost in preparation and names the nucleus; no step earned."),
              off_topic: w("Plant cells have a large central vacuole full of cell sap that keeps the cell firm.", 0, "Describes the plant vacuole; does not explain this cheek cell."),
            },
          ),
        ),
      ],
    },
    {
      title: "Part 2: Membranes and transport ({points} points)",
      instructions: "",
      items: [
        mc(1, "The cell membrane is made mainly of:", "D", "Cellulose fibres", "A single layer of protein", "Starch", "A phospholipid bilayer with proteins"),
        mc(1, "Osmosis is the movement of:", "B", "Salt into a cell", "Water across a partially permeable membrane", "Glucose against its gradient", "Proteins out of a cell"),
        mc(1, "Which process needs energy from ATP?", "A", "Active transport", "Diffusion", "Osmosis", "Facilitated diffusion"),
        mc(1, "A red blood cell placed in pure water will:", "C", "Shrink", "Stay the same", "Swell and may burst", "Lose all its water"),
        mc(2, "Oxygen moves from the air sacs of the lungs into the blood because:", "B", "It is pumped by active transport", "Its concentration is higher in the air sacs", "The blood pulls it in by osmosis", "Red blood cells engulf it"),
        mc(2, "Root hair cells take in nitrate ions from soil where nitrate is less concentrated than inside the cell. This uptake must be:", "D", "Osmosis", "Simple diffusion", "Facilitated diffusion", "Active transport"),
        short(
          "A cylinder of potato is soaked in a salt solution for an hour. Its mass falls from 5.0 g to 4.6 g.",
          part(
            "(a)",
            2,
            "Calculate the percentage change in mass. Show your work.",
            "Change = 4.6 - 5.0 = -0.4 g; -0.4 / 5.0 x 100 = -8%, an 8% decrease.",
            [
              ["Finds the change in mass: 5.0 - 4.6 = 0.4 g", 1],
              ["Divides by the starting 5.0 g: an 8 percent decrease (-8%)", 1],
            ],
            {
              full: w("change = 4.6 - 5.0 = -0.4 g\n-0.4 / 5.0 x 100 = -8%, an 8% decrease", 2, "The 0.4 g change over the starting 5.0 g, an 8% decrease: both steps."),
              partial: w("5.0 - 4.6 = 0.4 g\n0.4 / 4.6 x 100 = 8.7% decrease", 1, "Finds the 0.4 g change but divides by the final 4.6 g instead of the starting 5.0 g (8%)."),
              wrong: w("4.6 / 5.0 = 0.92, so the mass changed by 92%", 0, "92% is the mass that remains; the 0.4 g change is never found."),
              off_topic: w("Potato cells store starch, which turns blue-black when you add iodine.", 0, "Describes the starch test; no change in mass calculated."),
            },
          ),
          part(
            "(b)",
            3,
            "Explain the change in mass in terms of water movement, and predict what would happen to a cylinder soaked in pure water.",
            "Water left the potato cells by osmosis because the salt solution is more concentrated (lower water potential) than the cell sap. In pure water, water moves into the cells by osmosis and the cylinder gains mass.",
            [
              ["Water left the potato cells by osmosis", 1],
              ["Because the salt solution is more concentrated (lower water potential) than the cell sap", 1],
              ["Predicts that in pure water the cylinder gains mass as water moves in", 1],
            ],
            {
              full: w(
                "Water left the cells by osmosis because the salt solution is more concentrated than the cell sap. In pure water, water moves in and the cylinder gains mass.",
                3,
                "Osmosis, the reason and the right prediction: all three steps.",
              ),
              partial: w("Water moved out by osmosis, so it got lighter. In pure water it would get heavier.", 2, "Water out by osmosis and the right prediction, but never says why (the solution is more concentrated)."),
              wrong: w("Salt went into the potato and dissolved some of it, so it lost mass. In pure water it would lose mass too.", 0, "No water movement or osmosis, and the wrong prediction for pure water; no step earned."),
              off_topic: w("Active transport moves ions against their concentration gradient using energy from respiration.", 0, "Explains active transport, not the osmotic water loss asked about."),
            },
          ),
        ),
      ],
    },
    {
      title: "Part 3: Cell division ({points} points)",
      instructions: "",
      items: [
        mc(1, "Mitosis produces two daughter cells that are:", "C", "Different from the parent", "Gametes", "Genetically identical to the parent", "Half the parent's chromosome number"),
        mc(1, "A normal human body cell contains:", "A", "46 chromosomes", "23 chromosomes", "44 chromosomes", "92 chromosomes"),
        mc(1, "Meiosis produces:", "D", "Skin cells", "Root tip cells", "Red blood cells", "Gametes"),
        mc(1, "During which stage of mitosis do the chromosomes line up across the middle of the cell?", "B", "Prophase", "Metaphase", "Anaphase", "Telophase"),
        mc(2, "A cell with 20 chromosomes divides by meiosis. Each gamete it produces has:", "C", "40 chromosomes", "20 chromosomes", "10 chromosomes", "5 chromosomes"),
        mc(2, "Cancer cells differ from normal cells mainly because they:", "A", "Divide without control", "Have no DNA", "Cannot divide", "Lack a cell membrane"),
        short(
          "A biologist counts 500 cells in a root tip and finds 40 of them in mitosis. One cell cycle in this root tip takes 20 hours.",
          part(
            "(a)",
            2,
            "Estimate how long mitosis lasts, in hours. Show your work.",
            "40 / 500 = 0.08 of the cells are in mitosis, so mitosis takes about 0.08 x 20 = 1.6 hours.",
            [
              ["Finds the fraction of cells in mitosis: 40 / 500 = 0.08", 1],
              ["Multiplies by the 20-hour cycle: 1.6 hours", 1],
            ],
            {
              full: w("40 / 500 = 0.08 of the cells are in mitosis\n0.08 x 20 h = 1.6 hours", 2, "Fraction 0.08 and 1.6 hours: both steps."),
              partial: w("40 / 500 = 0.08\n0.08 x 20 = 16 hours", 1, "Right fraction 0.08, but 0.08 x 20 is 1.6 hours, not 16."),
              wrong: w("500 / 40 = 12.5 hours", 0, "Divides the wrong way and never uses the 20-hour cycle; no step earned."),
              off_topic: w("The root tip is squashed and stained so the chromosomes can be seen under the microscope.", 0, "Describes making a root tip squash; no time estimated."),
            },
          ),
          part(
            "(b)",
            3,
            "Explain why cells in a root tip divide by mitosis rather than meiosis, and state why the plant needs this division.",
            "Mitosis gives cells genetically identical to the parent with the full chromosome number; meiosis halves the chromosome number and makes gametes, which are only for sexual reproduction. The root needs new cells to grow (and to repair damage).",
            [
              ["Mitosis gives cells genetically identical to the parent, with the full chromosome number", 1],
              ["Meiosis halves the chromosome number and makes gametes, which are only for sexual reproduction", 1],
              ["The root needs new cells to grow (or to repair damage)", 1],
            ],
            {
              full: w(
                "Mitosis makes cells identical to the parent with the full set of chromosomes. Meiosis halves the number and makes gametes for reproduction. The root needs new cells to grow.",
                3,
                "Identical cells, why not meiosis, and growth: all three steps.",
              ),
              partial: w("The root has to grow longer into the soil, so it needs lots of new cells.", 1, "Gives the growth reason only; nothing on identical cells or why meiosis is not used."),
              wrong: w("Root cells divide by meiosis so that the plant can make seeds.", 0, "Says root tips use meiosis to make seeds; no step earned."),
              off_topic: w("In mitosis the chromosomes line up in the middle of the cell and are pulled apart to the two ends.", 0, "Describes the stages of mitosis; does not explain why mitosis rather than meiosis."),
            },
          ),
        ),
      ],
    },
  ],
});

/* ---------- worked-midterm style: descriptive statistics and probability ---------- */

const WORKED_INSTRUCTIONS = "Show all work. Answers without justification receive no credit. No calculators. There are 5 problems worth a total of 50 points.";

const statisticsMidterm = assemble({
  name: "statistics-midterm",
  style_pack: "worked-midterm",
  subject: "Descriptive statistics and basic probability",
  title: "STAT 101 midterm — Practice test, version 1",
  minutes: 50,
  general_instructions: "",
  sections: [
    {
      title: "",
      instructions: WORKED_INSTRUCTIONS,
      items: [
        worked(
          tex`The numbers of books eight students read over the summer are $2, 4, 4, 4, 5, 5, 7, 9$.`,
          part(
            "(a)",
            4,
            "Find the mean and the median.",
            tex`Mean $= 40/8 = 5$. Ordered, the middle two values are $4$ and $5$, so the median is $4.5$.`,
            [
              ["Mean: the sum 40 divided by 8 gives 5", 2],
              ["Median: the middle two ordered values 4 and 5 give 4.5", 2],
            ],
            {
              full: w("sum = 2+4+4+4+5+5+7+9 = 40\nmean = 40/8 = 5\nordered: 2 4 4 4 5 5 7 9, middle two are 4 and 5\nmedian = (4+5)/2 = 4.5", 4, "Mean 5 and median 4.5, both with working."),
              partial: w("mean = 40/8 = 5\nmedian = 4, the most common value", 2, "Mean of 5 is right; gives the mode 4 instead of the median 4.5."),
              wrong: w("mean = (2+9)/2 = 5.5\nmedian = 4 because it appears most", 0, "Averages only the smallest and largest values and gives the mode as the median; no step earned."),
              off_topic: w("The data are counts, so a dot plot is the best way to show them.", 0, "Discusses how to graph the data; no mean or median."),
            },
          ),
          part(
            "(b)",
            6,
            "Treating the data as a whole population, find the variance and the standard deviation.",
            tex`Deviations from $5$: $-3, -1, -1, -1, 0, 0, 2, 4$; squares add to $32$. Variance $= 32/8 = 4$, standard deviation $= \sqrt{4} = 2$.`,
            [
              ["Squared deviations from the mean 5 add up to 32", 2],
              ["Population variance: 32 / 8 = 4", 2],
              ["Standard deviation: the square root of 4 is 2", 2],
            ],
            {
              full: w("deviations: -3 -1 -1 -1 0 0 2 4\nsquares: 9 1 1 1 0 0 4 16, sum = 32\nvariance = 32/8 = 4\nsd = sqrt(4) = 2", 6, "Sum of squares 32, variance 4 and standard deviation 2: all three steps."),
              partial: w("squares: 9 1 1 1 0 0 4 16, sum = 32\nvariance = 32/8 = 4", 4, "Sum of squares 32 and variance 4 are right; the standard deviation of 2 is never found."),
              wrong: w("sd = range / 4 = (9 - 2) / 4 = 1.75\nvariance = 1.75 x 2 = 3.5", 0, "Uses a range rule of thumb and doubles it for the variance; no step earned."),
              off_topic: w("The 9 is far above the other values, so the data are skewed to the right and the mean is pulled up.", 0, "Comments on skewness; no variance or standard deviation computed."),
            },
          ),
        ),
        worked(
          "A fair six-sided die is rolled twice.",
          part(
            "(a)",
            6,
            tex`Find the probability that the two numbers add up to $8$.`,
            tex`There are $36$ equally likely ordered outcomes; $(2,6), (3,5), (4,4), (5,3), (6,2)$ add up to $8$, so the probability is $5/36$.`,
            [
              ["Counts 36 equally likely ordered outcomes", 2],
              ["Finds the 5 outcomes with sum 8: (2,6), (3,5), (4,4), (5,3), (6,2)", 2],
              ["Probability = favourable outcomes / 36 = 5/36 (follow-through from the count)", 2],
            ],
            {
              full: w("36 equally likely outcomes\nsum 8: (2,6) (3,5) (4,4) (5,3) (6,2), 5 outcomes\nP = 5/36", 6, "36 outcomes, the 5 that sum to 8, and 5/36: all three steps."),
              partial: w("36 outcomes\nsum 8: (2,6) (3,5) (4,4), 3 ways\nP = 3/36 = 1/12", 4, "Counts 36 outcomes and divides by 36, but misses (5,3) and (6,2): 5 ways, not 3."),
              wrong: w("The sums go from 2 to 12, that is 11 sums, so P(8) = 1/11", 0, "Treats the 11 sums as equally likely; no step earned."),
              off_topic: w("The two rolls are independent, so the first roll does not change the second.", 0, "States that the rolls are independent; no outcomes counted and no probability."),
            },
          ),
          part(
            "(b)",
            6,
            tex`Find the probability that at least one of the rolls is a $6$.`,
            tex`$P(\text{no } 6 \text{ on one roll}) = 5/6$, so $P(\text{no } 6 \text{ on either}) = 25/36$ and $P(\text{at least one } 6) = 1 - 25/36 = 11/36$.`,
            [
              ["P(no six on one roll) = 5/6", 2],
              ["P(no six on both rolls) = (5/6)^2 = 25/36", 2],
              ["P(at least one six) = 1 - 25/36 = 11/36", 2],
            ],
            {
              full: w("P(no 6 on one roll) = 5/6\nP(no 6 on both) = 5/6 x 5/6 = 25/36\nP(at least one 6) = 1 - 25/36 = 11/36", 6, "No-six chance 5/6, both 25/36, complement 11/36: all three steps."),
              partial: w("P(no 6) = 5/6 x 5/6 = 25/36", 4, "Finds P(no six on either roll) = 25/36 but never subtracts it from 1 (11/36)."),
              wrong: w("1/6 + 1/6 = 2/6 = 1/3", 0, "Adds the single-roll chances, counting (6,6) twice; no step earned."),
              off_topic: w("The expected number of sixes in two rolls is 2 x 1/6 = 1/3.", 0, "Computes the expected number of sixes, not the probability of at least one."),
            },
          ),
        ),
        worked(
          tex`In a class of $40$ students, $24$ play a sport, $10$ play a musical instrument and $6$ do both.`,
          part(
            "(a)",
            5,
            "How many students do neither?",
            tex`At least one activity: $24 + 10 - 6 = 28$, so $40 - 28 = 12$ students do neither.`,
            [
              ["Finds the 28 students doing at least one activity (24 + 10 - 6)", 3],
              ["Neither: 40 - 28 = 12", 2],
            ],
            {
              full: w("at least one = 24 + 10 - 6 = 28\nneither = 40 - 28 = 12 students", 5, "28 with at least one activity and 12 with neither: both steps."),
              partial: w("sport only = 24 - 6 = 18, music only = 10 - 6 = 4\n18 + 4 + 6 = 28 do something", 3, "Correctly finds the 28 who do at least one activity but never subtracts from 40 (12 do neither)."),
              wrong: w("40 - 24 - 10 - 6 = 0, so no student does neither", 0, "Subtracts the overlap instead of adding it back; no step earned."),
              off_topic: w("Draw a Venn diagram with two circles, sport and music, with the 6 in the overlap.", 0, "Describes a Venn diagram; no count of students doing neither."),
            },
          ),
          part(
            "(b)",
            5,
            "A student who plays a sport is chosen at random. Find the probability that this student also plays an instrument.",
            tex`Only the $24$ sport players count: $P = 6/24 = 1/4$.`,
            [
              ["Restricts to the 24 sport players as the denominator", 3],
              ["P = 6/24 = 1/4", 2],
            ],
            {
              full: w("Only the 24 sport players count.\nP(instrument | sport) = 6/24 = 1/4", 5, "Conditions on the 24 sport players and gets 6/24 = 1/4: both steps."),
              partial: w("Of the 24 who play a sport, 10 play an instrument, so P = 10/24 = 5/12", 3, "Uses the 24 sport players as the denominator but counts all 10 instrument players, not the 6 who do both."),
              wrong: w("P = 6/40 = 3/20", 0, "Gives the chance of doing both over the whole class, not given a sport; no step earned."),
              off_topic: w("Sport and music are independent only if P(both) = P(sport) x P(music).", 0, "States the test for independence; no conditional probability found."),
            },
          ),
        ),
        worked(
          tex`Heights of adult women in a town are approximately normal with mean $165$ cm and standard deviation $6$ cm.`,
          part(
            "(a)",
            5,
            tex`Use the 68–95–99.7 rule to estimate the percentage of women between $153$ cm and $177$ cm tall.`,
            tex`$153 = 165 - 2(6)$ and $177 = 165 + 2(6)$: within two standard deviations of the mean, about $95\%$.`,
            [
              ["153 and 177 are 2 standard deviations below and above the mean (165 - 12 and 165 + 12)", 3],
              ["About 95 percent of women", 2],
            ],
            {
              full: w("153 = 165 - 2(6) and 177 = 165 + 2(6)\nwithin 2 SD of the mean, so about 95%", 5, "Both limits 2 SD from the mean and 95%: both steps."),
              partial: w("153 and 177 are 12 cm = 2 SD either side of 165, so about 68% of women", 3, "Sees that the limits are 2 SD from the mean but gives 68% (the 1 SD figure) instead of 95%."),
              wrong: w("(177 - 153) / 165 = 0.145, so about 14.5%", 0, "Divides the width by the mean; no use of the SD or the rule."),
              off_topic: w("The normal curve is bell-shaped and symmetric, so the mean and median are both 165.", 0, "Describes the curve's shape; no percentage estimated."),
            },
          ),
          part(
            "(b)",
            3,
            tex`One woman is $180$ cm tall. Find her $z$-score and state in one sentence whether her height is unusual.`,
            tex`$z = (180 - 165)/6 = 2.5$. Her height is unusual: more than two standard deviations above the mean.`,
            [
              ["z = (180 - 165) / 6 = 2.5", 2],
              ["States she is unusually tall: more than 2 SD above the mean", 1],
            ],
            {
              full: w("z = (180 - 165)/6 = 15/6 = 2.5\nYes, unusually tall: more than 2 SD above the mean.", 3, "z = 2.5 and the correct judgement: both steps."),
              partial: w("z = (180 - 165)/6 = 2.5", 2, "Correct z-score of 2.5, but no statement on whether the height is unusual."),
              wrong: w("z = (180 - 165)/165 = 0.09, so she is close to average and not unusual", 0, "Divides by the mean instead of the SD, so z and the judgement are both wrong; no step earned."),
              off_topic: w("About 99.7% of the women are between 147 cm and 183 cm tall.", 0, "Applies the 3 SD rule to the whole town; no z-score for the 180 cm woman."),
            },
          ),
        ),
        worked(
          tex`A game costs 2 dollars to play. You roll a fair die once; if it shows a $6$ you win 9 dollars, otherwise you win nothing.`,
          part(
            "(a)",
            4,
            "Find the expected winnings from one game, before paying to play.",
            tex`$E = 9 \cdot \tfrac{1}{6} + 0 \cdot \tfrac{5}{6} = 1.50$ dollars.`,
            [
              ["Expected winnings: 9 x 1/6 + 0 x 5/6", 2],
              ["= 1.50 dollars", 2],
            ],
            {
              full: w("E = 9 x 1/6 + 0 x 5/6 = 9/6 = 1.50 dollars", 4, "Setup 9 x 1/6 and 1.50 dollars: both steps."),
              partial: w("P(6) = 1/6, so E = 9 x 1/6 = 1.6 dollars", 2, "Right setup 9 x 1/6, but 9/6 is 1.50 dollars, not 1.6."),
              wrong: w("E = (9 + 0)/2 = 4.50 dollars", 0, "Treats winning and losing as equally likely; no step earned."),
              off_topic: w("The chance of not rolling a 6 is 5/6, so you lose most of the time.", 0, "Gives P(no six) and a remark; no expected value."),
            },
          ),
          part(
            "(b)",
            6,
            "Find the expected net gain per game, and explain whether a player should expect to gain or lose money over many games.",
            tex`Net gain $= 1.50 - 2 = -0.50$ dollars per game: over many games a player loses about 50 cents a game on average.`,
            [
              ["Net gain = expected winnings - cost: 1.50 - 2", 2],
              ["= -0.50 dollars per game", 2],
              ["Interprets: over many games a player loses about 50 cents a game on average", 2],
            ],
            {
              full: w(
                "net = 1.50 - 2 = -0.50 dollars a game\nOver many games a player loses about 50 cents a game on average, so expect to lose money.",
                6,
                "Net gain of -0.50 dollars and the long-run interpretation: all three steps.",
              ),
              partial: w("net = 1.50 - 2 = -0.50 dollars", 4, "Net gain of -0.50 dollars is right; no interpretation over many games."),
              wrong: w("net = 9 - 2 = 7 dollars, so a player should expect to win money", 0, "Uses the prize, not the expected winnings, and concludes the player wins; no step earned."),
              off_topic: w("For the game to be fair the prize should be 12 dollars, so that 12 x 1/6 = 2.", 0, "Works out a fair prize instead of this game's expected net gain."),
            },
          ),
        ),
      ],
    },
  ],
});

/* ---------- worked-midterm style: differential calculus ---------- */

const calculusMidterm = assemble({
  name: "calculus-midterm",
  style_pack: "worked-midterm",
  subject: "Differential calculus",
  title: "MATH 140 midterm — Practice test, version 1",
  minutes: 50,
  general_instructions: "",
  sections: [
    {
      title: "",
      instructions: WORKED_INSTRUCTIONS,
      items: [
        worked(
          "Evaluate each limit. If a limit does not exist, explain why.",
          part(
            "(a)",
            5,
            tex`$\displaystyle \lim_{x \to 4} \frac{x^2 - 16}{x - 4}$`,
            tex`$\frac{x^2 - 16}{x - 4} = \frac{(x - 4)(x + 4)}{x - 4} = x + 4$ for $x \ne 4$, so the limit is $8$.`,
            [
              ["Factors and cancels: (x - 4)(x + 4)/(x - 4) = x + 4 for x not 4", 3],
              ["Evaluates the limit: 8", 2],
            ],
            {
              full: w("(x^2 - 16)/(x - 4) = (x - 4)(x + 4)/(x - 4) = x + 4\nlimit = 4 + 4 = 8", 5, "Factors, cancels and evaluates to 8: both steps."),
              partial: w("(x^2 - 16)/(x - 4) = (x - 4)(x + 4)/(x - 4) = x + 4", 3, "Factors and cancels correctly but never evaluates the limit (8)."),
              wrong: w("Put x = 4: 0/0 = 0, so the limit is 0", 0, "Treats 0/0 as 0; no factoring and the wrong limit."),
              off_topic: w("The function is not defined at x = 4, so it is not continuous there.", 0, "Notes the discontinuity; does not evaluate the limit."),
            },
          ),
          part(
            "(b)",
            5,
            tex`$\displaystyle \lim_{x \to \infty} \frac{6x^2 + 1}{3x^2 - 2x}$`,
            tex`Dividing top and bottom by $x^2$ gives $\frac{6 + 1/x^2}{3 - 2/x} \to \frac{6}{3} = 2$.`,
            [
              ["Divides numerator and denominator by x^2 (or compares leading terms)", 3],
              ["Limit = 6/3 = 2", 2],
            ],
            {
              full: w("Divide top and bottom by x^2:\n(6 + 1/x^2)/(3 - 2/x) -> (6 + 0)/(3 - 0) = 2", 5, "Divides by x^2 and gets 2: both steps."),
              partial: w("Divide by x^2: (6 + 1/x^2)/(3 - 2/x)\n-> 6/3 = 3", 3, "Divides by x^2 correctly, but 6/3 is 2, not 3."),
              wrong: w("infinity / infinity = 1, so the limit is 1", 0, "Treats infinity over infinity as 1; no step earned."),
              off_topic: w("3x^2 - 2x = x(3x - 2), so the bottom is zero at x = 0 and x = 2/3.", 0, "Finds where the denominator is zero; does not evaluate the limit at infinity."),
            },
          ),
        ),
        worked(
          "Differentiate each function. You do not need to simplify your answers.",
          part(
            "(a)",
            6,
            tex`$f(x) = e^{x} \sin x$`,
            tex`Product rule: $f'(x) = e^{x} \sin x + e^{x} \cos x$.`,
            [
              ["Applies the product rule: (e^x)' sin x + e^x (sin x)'", 3],
              ["Correct derivative: e^x sin x + e^x cos x", 3],
            ],
            {
              full: w("f'(x) = e^x sin x + e^x cos x", 6, "Product rule applied and the derivative is right: both steps."),
              partial: w("product rule: f' = e^x sin x + e^x (sin x)'\n= e^x sin x - e^x cos x", 3, "Applies the product rule, but the derivative of sin x is +cos x, not -cos x."),
              wrong: w("f'(x) = e^x cos x", 0, "Multiplies the two derivatives instead of using the product rule; wrong result."),
              off_topic: w("f(x) = 0 when sin x = 0, that is at x = 0, pi, 2pi, ...", 0, "Finds the zeros of f, not its derivative."),
            },
          ),
          part(
            "(b)",
            6,
            tex`$g(x) = (x^2 + 3x)^4$`,
            tex`Chain rule: $g'(x) = 4(x^2 + 3x)^3 (2x + 3)$.`,
            [
              ["Outer derivative: 4(x^2 + 3x)^3", 3],
              ["Times the inner derivative (2x + 3)", 3],
            ],
            {
              full: w("g'(x) = 4(x^2 + 3x)^3 (2x + 3)", 6, "Outer derivative times the inner derivative: both steps."),
              partial: w("g'(x) = 4(x^2 + 3x)^3", 3, "Outer derivative is right, but the chain-rule factor (2x + 3) is missing."),
              wrong: w("g'(x) = (2x + 3)^4", 0, "Differentiates only the inside and keeps the power; neither step earned."),
              off_topic: w("Expanded, (x^2 + 3x)^4 is a polynomial of degree 8.", 0, "States the degree of g; no derivative."),
            },
          ),
        ),
        worked(
          tex`Consider the circle $x^2 + y^2 = 25$.`,
          part(
            "(a)",
            6,
            tex`Use implicit differentiation to find $\dfrac{dy}{dx}$.`,
            tex`$2x + 2y \frac{dy}{dx} = 0$, so $\frac{dy}{dx} = -\frac{x}{y}$.`,
            [
              ["Differentiates both sides, with the chain rule on y^2: 2x + 2y dy/dx = 0", 3],
              ["Solves: dy/dx = -x/y", 3],
            ],
            {
              full: w("2x + 2y dy/dx = 0\ndy/dx = -2x/(2y) = -x/y", 6, "Implicit derivative and dy/dx = -x/y: both steps."),
              partial: w("2x + 2y dy/dx = 0\ndy/dx = x/y", 3, "Differentiates implicitly correctly, but solving gives -x/y, not x/y."),
              wrong: w("y = 25 - x^2, so dy/dx = -2x", 0, "Treats y^2 as y, so no implicit differentiation and the wrong derivative."),
              off_topic: w("This is a circle with centre (0, 0) and radius 5.", 0, "Identifies the circle; no derivative."),
            },
          ),
          part(
            "(b)",
            4,
            tex`Find an equation of the tangent line to the circle at the point $(3, 4)$.`,
            tex`The slope at $(3, 4)$ is $-3/4$, so the tangent line is $y - 4 = -\frac{3}{4}(x - 3)$.`,
            [
              ["Slope at (3, 4): -3/4", 2],
              ["Tangent line: y - 4 = -3/4 (x - 3)", 2],
            ],
            {
              full: w("slope = -x/y = -3/4\ny - 4 = -3/4 (x - 3)", 4, "Slope -3/4 and the tangent line: both steps."),
              partial: w("slope = -3/4 at (3, 4)", 2, "Correct slope -3/4, but no equation of the tangent line."),
              wrong: w("slope = 4/3, because the line goes from (0, 0) to (3, 4)", 0, "Uses 4/3, the slope of the radius, not the tangent; no line written."),
              off_topic: w("(3, 4) is on the circle because 9 + 16 = 25.", 0, "Checks the point lies on the circle; no slope or tangent line."),
            },
          ),
        ),
        worked(
          tex`Each side of a square grows at a constant rate of $2\ \text{cm}/\text{s}$.`,
          part(
            "(a)",
            5,
            tex`How fast is the area of the square increasing at the instant when each side is $10$ cm long?`,
            tex`$A = s^2$, so $\frac{dA}{dt} = 2s \frac{ds}{dt} = 2(10)(2) = 40\ \text{cm}^2/\text{s}$.`,
            [
              ["Differentiates A = s^2 with respect to time: dA/dt = 2s ds/dt", 3],
              ["Substitutes s = 10 and ds/dt = 2: 40 cm^2/s", 2],
            ],
            {
              full: w("A = s^2\ndA/dt = 2s ds/dt = 2(10)(2) = 40", 5, "Related-rates equation and 40: both steps."),
              partial: w("A = s^2, so dA/dt = 2s ds/dt", 3, "Sets up dA/dt = 2s ds/dt correctly but never substitutes to get 40."),
              wrong: w("A = 10^2 = 100, so the area grows at 100 cm^2/s", 0, "Gives the area, not its rate of change; no differentiation."),
              off_topic: w("The perimeter is 4s, so it grows at 4 x 2 = 8 cm/s.", 0, "Finds the rate of change of the perimeter, not the area."),
            },
          ),
          part(
            "(b)",
            3,
            "State the units of your answer and explain in one sentence what it means.",
            tex`Square centimetres per second ($\text{cm}^2/\text{s}$): at that instant the area is growing by $40$ square centimetres each second.`,
            [
              ["Units: cm^2/s", 1],
              ["Meaning: at that instant the area grows by 40 square centimetres each second", 2],
            ],
            {
              full: w("cm^2/s. When the side is 10 cm, the area is growing by 40 square cm every second.", 3, "Units and meaning: both steps."),
              partial: w("The units are cm^2 per second.", 1, "Units are right; no sentence on what the rate means."),
              wrong: w("cm/s. It means the side grows by 40 cm each second.", 0, "Wrong units, and reads the rate as the side's growth; no step earned."),
              off_topic: w("If the side keeps growing at 2 cm/s, it will reach 20 cm after 5 seconds.", 0, "Works out when the side reaches 20 cm; no units or meaning of the area rate."),
            },
          ),
        ),
        worked(
          tex`Two positive numbers have a sum of $20$.`,
          part(
            "(a)",
            4,
            "Write their product as a function of one of the numbers and state its domain.",
            tex`If one number is $x$, the other is $20 - x$: $P(x) = x(20 - x)$ with domain $0 < x < 20$.`,
            [
              ["Product as a function of one number: P(x) = x(20 - x)", 2],
              ["Domain: 0 < x < 20", 2],
            ],
            {
              full: w("Let x be one number, so the other is 20 - x.\nP(x) = x(20 - x), domain 0 < x < 20", 4, "Product function and domain: both steps."),
              partial: w("P(x) = x(20 - x)", 2, "Correct product function, but the domain 0 < x < 20 is not stated."),
              wrong: w("P(x) = x + (20 - x) = 20, domain all x", 0, "Writes the sum, not the product, and the wrong domain; no step earned."),
              off_topic: w("Two numbers with a sum of 20 are, for example, 5 and 15 or 8 and 12.", 0, "Lists example pairs; no function or domain."),
            },
          ),
          part(
            "(b)",
            6,
            "Find the two numbers that make the product as large as possible. Justify that your answer is a maximum.",
            tex`$P'(x) = 20 - 2x = 0$ gives $x = 10$, so both numbers are $10$; $P''(x) = -2 < 0$, so this is a maximum (product $100$).`,
            [
              ["P'(x) = 20 - 2x, set to 0", 2],
              ["x = 10, so both numbers are 10", 2],
              ["Justifies a maximum: P''(x) = -2 < 0, or P' changes from positive to negative", 2],
            ],
            {
              full: w("P'(x) = 20 - 2x = 0, so x = 10: the numbers are 10 and 10.\nP''(x) = -2 < 0, so it is a maximum (P = 100).", 6, "Derivative, x = 10 and the second-derivative test: all three steps."),
              partial: w("P'(x) = 20 - 2x = 0, so x = 10.\nThe numbers are 10 and 10.", 4, "Critical point x = 10 and the numbers 10 and 10 are right; no justification that it is a maximum."),
              wrong: w("P'(x) = 20 - x = 0, so x = 20: the numbers are 20 and 0.", 0, "Wrong derivative; 20 and 0 give a product of 0 and 0 is not positive; no step earned."),
              off_topic: w("The product is smallest, 0, when one number is 0 and the other is 20.", 0, "Discusses the smallest product at the ends, not the largest."),
            },
          ),
        ),
      ],
    },
  ],
});

/* ---------- fill-in-quiz style: Renaissance art ---------- */

const renaissanceQuiz = assemble({
  name: "renaissance-quiz",
  style_pack: "fill-in-quiz",
  subject: "Renaissance art",
  title: "ARTH 101 quiz: Renaissance art — Practice test, version 1",
  minutes: 25,
  general_instructions:
    "Answer every question on this sheet. In Part A write the letter of the matching definition on the line. In Part B write one word or short phrase in each blank. In Part C circle True or False. No notes.",
  sections: [
    {
      title: "Part A: Matching ({points} points)",
      instructions: "Match each term to its definition. Each definition is used once.",
      items: [
        {
          kind: "match",
          stem: "Match each Renaissance art term on the left to its definition on the right.",
          left: ["Fresco", "Linear perspective", "Chiaroscuro", "Sfumato", "Contrapposto", "Patron"],
          right: [
            "Soft, smoky blending of tones without sharp outlines",
            "A person or group who pays for and commissions works of art",
            "Painting on wet plaster so the pigment binds as it dries",
            "A pose with the weight on one leg and the body gently turned",
            "Lines meeting at a vanishing point to show depth",
            "Strong contrast of light and dark to model form",
          ],
          key: ["C", "E", "F", "A", "D", "B"],
        },
      ],
    },
    {
      title: "Part B: Fill in the blank ({points} points, 1 point each)",
      instructions: "",
      items: [
        fill("Michelangelo painted the ceiling of the ______ Chapel in Rome.", "Sistine"),
        fill("The dome of Florence Cathedral was designed by ______.", "Brunelleschi", "Filippo Brunelleschi"),
        fill("The banking family that paid for many artists in Florence was the ______ family.", "Medici"),
        fill("Raphael's fresco The School of ______ shows ancient philosophers.", "Athens"),
        fill("Botticelli's The Birth of ______ shows a goddess standing on a shell.", "Venus"),
        fill("Before oil paint spread, many panels were painted in egg ______.", "tempera"),
        fill("Leonardo's portrait of a smiling woman, now in the Louvre, is the ______.", "Mona Lisa", "the Mona Lisa", "La Gioconda"),
        fill("The revival of classical Greek and Roman learning was called ______.", "humanism", "Renaissance humanism"),
      ],
    },
    {
      title: "Part C: True or false ({points} points, 1 point each)",
      instructions: "",
      items: [
        tf("The Renaissance began in Italy.", "True"),
        tf("Michelangelo was mainly a painter and never made sculpture.", "False"),
        tf("Jan van Eyck was a Flemish painter known for oil painting.", "True"),
        tf("Donatello was a Renaissance sculptor from Florence.", "True"),
        tf("Renaissance artists avoided showing the human body accurately.", "False"),
        tf("The printing press helped spread Renaissance ideas across Europe.", "True"),
      ],
    },
  ],
});

export const SUBMISSION_EXAMS: AuthoredExam[] = [tectonicsQuiz, coastalFinal, cellsFinal, statisticsMidterm, calculusMidterm, renaissanceQuiz];

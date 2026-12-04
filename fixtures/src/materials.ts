/** Study-material bundles. Each is on a different subject from its pack's sample tests. */

export type Slide = { title: string; bullets: string[] } | { title: string; imageRows: [string, string][] };
export type WebSection = { heading: string; paragraphs: string[]; list?: string[]; table?: [string, string][] };
export type Bundle = {
  pack: string;
  deckTitle: string;
  deckSubtitle: string;
  slides: Slide[];
  webTitle: string;
  webIntro: string;
  webSections: WebSection[];
  topicList: string[];
};

export const BUNDLES: Bundle[] = [
  {
    pack: "mc-quiz",
    deckTitle: "Plate Tectonics",
    deckSubtitle: "GEOL 110 · Lecture 7",
    slides: [
      {
        title: "From continental drift to plate tectonics",
        bullets: [
          "Alfred Wegener proposed continental drift in 1912",
          "Evidence: matching coastlines, matching rock belts, and fossils such as Mesosaurus on both sides of the Atlantic",
          "The supercontinent Pangaea began to break apart about 200 million years ago",
          "Wegener could not explain what force moved the continents",
        ],
      },
      {
        title: "Earth's outer layers",
        bullets: [
          "The lithosphere is the rigid outer shell: the crust plus the uppermost mantle",
          "It is broken into about a dozen major plates",
          "The plates ride on the weaker, ductile asthenosphere",
          "Plates move about 2 to 10 centimeters per year",
        ],
      },
      {
        title: "Divergent boundaries",
        bullets: [
          "Plates move apart and new crust forms between them",
          "Example: the Mid-Atlantic Ridge is a divergent boundary",
          "On land, divergence creates rift valleys such as the East African Rift",
        ],
      },
      {
        title: "Seafloor spreading",
        bullets: [
          "Harry Hess proposed seafloor spreading in 1962",
          "Magma rises at ridges, cools, and moves outward on both sides",
          "Vine and Matthews (1963) explained the symmetric magnetic stripes as a record of magnetic reversals",
          "The oldest ocean floor is about 180 million years old",
        ],
      },
      {
        title: "Convergent boundaries",
        bullets: [
          "Plates move toward each other",
          "Oceanic lithosphere subducts beneath continental lithosphere because it is denser",
          "Subduction creates deep trenches and volcanic arcs",
          "Continental collision built the Himalayas, where the Indian Plate meets the Eurasian Plate",
        ],
      },
      {
        title: "Transform boundaries",
        bullets: [
          "Plates slide past each other; crust is neither created nor destroyed",
          "Example: the San Andreas Fault, between the Pacific Plate and the North American Plate",
          "Movement produces frequent shallow earthquakes",
        ],
      },
      {
        title: "Key numbers",
        imageRows: [
          ["Mariana Trench", "about 11,000 m deep, the deepest point in the ocean"],
          ["Ring of Fire", "about 75% of the world's active volcanoes"],
        ],
      },
      {
        title: "Hot spots",
        bullets: [
          "The Hawaiian Islands formed over a hot spot, far from any plate boundary",
          "The plate moves over a mantle plume, so the islands get older toward the northwest",
        ],
      },
      {
        title: "What drives the plates?",
        bullets: [
          "Slab pull is considered the strongest driving force",
          "Ridge push and mantle convection also contribute",
        ],
      },
    ],
    webTitle: "Plate Tectonics: A Study Guide",
    webIntro:
      "Plate tectonics is the theory that Earth's outer shell is divided into moving plates. This guide walks through how the idea developed, the three kinds of plate boundary, and what keeps the plates in motion.",
    webSections: [
      {
        heading: "How the idea developed",
        paragraphs: [
          "In 1912 the German meteorologist Alfred Wegener argued that the continents had once been joined and had since drifted apart. He pointed to the fit of the coastlines across the Atlantic, to rock belts that line up from one continent to another, and to fossils of the freshwater reptile Mesosaurus found in both South America and Africa.",
          "Wegener named the ancient supercontinent Pangaea. Later work showed that Pangaea began to break apart about 200 million years ago. His idea was rejected for decades because he could not name a force able to move continents.",
        ],
      },
      {
        heading: "Plates and the layers beneath them",
        paragraphs: [
          "The rigid outer shell of the planet, called the lithosphere, includes the crust and the uppermost mantle. It is broken into about a dozen major plates. Beneath it lies the asthenosphere, a hot and ductile layer of the mantle that the lithosphere plates slide over.",
          "Plate motion is slow. Measurements from satellites show that plates travel roughly 2 to 10 cm per year, about as fast as fingernails grow.",
        ],
      },
      {
        heading: "Divergent boundaries and seafloor spreading",
        paragraphs: [
          "Where two plates move apart, magma rises to fill the gap and hardens into new crust. The Mid-Atlantic Ridge, which runs down the center of the Atlantic Ocean, is the best-known divergent boundary.",
          "Harry Hess, a geologist at Princeton, proposed in 1962 that the seafloor itself spreads away from these ridges. A year later Fred Vine and Drummond Matthews showed that bands of rock on either side of a ridge carry matching magnetic stripes, a record of reversals in Earth's magnetic field. Because old seafloor is eventually destroyed, the oldest ocean floor is only about 180 million years old, far younger than the continents.",
        ],
      },
      {
        heading: "Convergent boundaries",
        paragraphs: [
          "Where plates move toward each other, one usually sinks. Oceanic lithosphere is denser than continental lithosphere, so it subducts beneath the continent, forming a deep trench and a chain of volcanoes.",
          "When two continents meet, neither sinks easily and the crust crumples upward. The Himalayas are still rising where the Indian Plate pushes into the Eurasian Plate.",
        ],
        table: [
          ["Mariana Trench", "About 11,000 m deep; the deepest point in the ocean"],
          ["Ring of Fire", "Home to about 75% of the world's active volcanoes"],
        ],
      },
      {
        heading: "Transform boundaries",
        paragraphs: [
          "At a transform boundary two plates grind past each other sideways, and crust is neither made nor destroyed. California's San Andreas Fault marks the boundary between the Pacific Plate and the North American Plate, and it produces frequent shallow earthquakes.",
        ],
      },
      {
        heading: "Hot spots and driving forces",
        paragraphs: [
          "Not every volcano sits on a plate boundary. Hawaii formed over a hot spot in the middle of the Pacific Plate. As the plate moves over the plume, new islands form and older ones are carried to the northwest.",
        ],
        list: [
          "Slab pull: the weight of a sinking plate drags the rest of the plate behind it. It is considered the strongest of the driving forces.",
          "Ridge push: elevated crust at a ridge slides downhill away from it.",
          "Mantle convection: slow circulation of hot rock beneath the plates.",
        ],
      },
    ],
    topicList: [
      "Continental drift and its evidence",
      "Lithosphere, asthenosphere and plate motion",
      "Divergent boundaries",
      "Seafloor spreading and magnetic stripes",
      "Convergent boundaries and subduction",
      "Transform boundaries",
      "Hot spots",
      "Forces that drive plate motion",
    ],
  },
  {
    pack: "worked-midterm",
    deckTitle: "Describing Data and Basic Probability",
    deckSubtitle: "STAT 100 · Weeks 2 to 4",
    slides: [
      {
        title: "Measures of center",
        bullets: [
          "The mean is the sum of the values divided by the number of values",
          "Example: the data set 4, 8, 6, 5, 7 has a mean of 6",
          "The median is the middle value of the ordered data",
          "The median is resistant to outliers; the mean is not",
        ],
      },
      {
        title: "Measures of spread",
        bullets: [
          "The sample variance divides the sum of squared deviations by n − 1",
          "The standard deviation is the square root of the variance",
          "A larger standard deviation means the data are more spread out",
        ],
      },
      {
        title: "z-scores and the empirical rule",
        bullets: [
          "A z-score tells how many standard deviations a value is from the mean: z = (x − μ) / σ",
          "Empirical rule for bell-shaped data: about 68% of values lie within 1 standard deviation of the mean, 95% within 2, and 99.7% within 3",
        ],
      },
      {
        title: "Quartiles and outliers",
        bullets: [
          "The interquartile range is IQR = Q3 − Q1",
          "A value is flagged as an outlier if it lies more than 1.5 × IQR below Q1 or above Q3",
          "A boxplot shows the five-number summary",
        ],
      },
      {
        title: "Probability rules",
        bullets: [
          "Complement rule: P(not A) = 1 − P(A)",
          "Addition rule: P(A or B) = P(A) + P(B) − P(A and B)",
          "Every probability is between 0 and 1",
        ],
      },
      {
        title: "Independence and conditional probability",
        bullets: [
          "Events A and B are independent when P(A and B) = P(A) × P(B)",
          "Conditional probability: P(A | B) = P(A and B) / P(B)",
          "If A and B are independent, then P(A | B) = P(A)",
        ],
      },
      {
        title: "The binomial distribution",
        imageRows: [
          ["Binomial setting", "n independent trials, each with success probability p"],
          ["Mean", "np; with n = 20 and p = 0.3 the mean is 6"],
          ["Variance", "np(1 − p); with n = 20 and p = 0.3 the variance is 4.2"],
        ],
      },
      {
        title: "The central limit theorem",
        bullets: [
          "For large samples, the sample mean is approximately normally distributed, whatever the shape of the population",
          "Rule of thumb: the central limit theorem applies when n is at least 30",
        ],
      },
    ],
    webTitle: "Describing Data and Basic Probability: Course Notes",
    webIntro:
      "These notes cover the first statistics unit: summarizing a data set with a few numbers, spotting unusual values, and the basic rules of probability.",
    webSections: [
      {
        heading: "Center",
        paragraphs: [
          "The mean of a data set is the sum of its values divided by how many values there are. For example, the data set 4, 8, 6, 5, 7 has a mean of 6, because the values add to 30 and there are five of them.",
          "The median is the middle value once the data are put in order. One extreme value can drag the mean a long way, but it barely moves the median. For that reason the median is called resistant to outliers.",
        ],
      },
      {
        heading: "Spread",
        paragraphs: [
          "To measure spread, find how far each value is from the mean, square those deviations and add them up. The sample variance divides that total by n − 1 rather than by n.",
          "The standard deviation is the square root of the variance, which puts it back in the same units as the data.",
        ],
      },
      {
        heading: "Standardizing",
        paragraphs: [
          "A z-score measures how unusual a value is. It is computed as z = (x − μ) / σ, the distance from the mean in units of standard deviation.",
          "For bell-shaped data the empirical rule applies: about 68% of values fall within one standard deviation of the mean, about 95% within two, and about 99.7% within three.",
        ],
      },
      {
        heading: "Quartiles and outliers",
        paragraphs: [
          "The quartiles split ordered data into four equal parts. The interquartile range, IQR = Q3 − Q1, is the width of the middle half of the data.",
          "A common rule calls a value an outlier when it is more than 1.5 × IQR below Q1 or more than 1.5 × IQR above Q3.",
        ],
      },
      {
        heading: "Probability rules",
        paragraphs: ["Three rules are used constantly."],
        list: [
          "Complement rule: P(not A) = 1 − P(A).",
          "Addition rule: P(A or B) = P(A) + P(B) − P(A and B).",
          "Conditional probability: P(A | B) = P(A and B) / P(B), provided P(B) is not zero.",
        ],
      },
      {
        heading: "Independence",
        paragraphs: [
          "Two events are independent when knowing that one happened does not change the probability of the other. In symbols, A and B are independent exactly when P(A and B) = P(A) × P(B).",
        ],
      },
      {
        heading: "The binomial distribution",
        paragraphs: [
          "A binomial setting has a fixed number n of independent trials, each with the same probability p of success.",
        ],
        table: [
          ["Mean of a binomial count", "np. With n = 20 and p = 0.3, the mean is 6."],
          ["Variance of a binomial count", "np(1 − p). With n = 20 and p = 0.3, the variance is 4.2."],
        ],
      },
      {
        heading: "The central limit theorem",
        paragraphs: [
          "The central limit theorem says that the mean of a large random sample is approximately normally distributed, whatever the shape of the population. A common rule of thumb is that the approximation is good once n is at least 30.",
        ],
      },
    ],
    topicList: [
      "Mean and median",
      "Variance and standard deviation",
      "z-scores and the empirical rule",
      "Quartiles, IQR and outliers",
      "Complement and addition rules",
      "Independence and conditional probability",
      "The binomial distribution",
      "The central limit theorem",
    ],
  },
  {
    pack: "topical-final",
    deckTitle: "Coastal Ecosystems",
    deckSubtitle: "MARS 120 · Lecture 5",
    slides: [
      {
        title: "Where land meets the sea",
        bullets: [
          "Coastal ecosystems include estuaries, salt marshes, mangrove forests, seagrass meadows and coral reefs",
          "Estuaries form where freshwater from rivers mixes with seawater",
          "Salinity in an estuary changes with the tides and with river flow",
          "Coastal zones are among the most productive habitats on Earth",
        ],
      },
      {
        title: "Mangrove forests",
        bullets: [
          "Mangroves grow in warm, sheltered tropical shorelines",
          "Aerial roots called pneumatophores let the trees take in oxygen from waterlogged mud",
          "Tangled prop roots reduce wave energy by up to 70% and trap sediment",
          "Mangrove roots shelter young fish, crabs and shrimp",
        ],
      },
      {
        title: "Salt marshes",
        bullets: [
          "Cordgrass (Spartina) is the dominant plant of Atlantic salt marshes",
          "Marsh plants are arranged in bands according to how long the tide floods them",
          "Salt marshes act as nurseries for juvenile fish and shellfish",
          "Marsh soil filters runoff before it reaches open water",
        ],
      },
      {
        title: "Seagrass meadows",
        bullets: [
          "Seagrasses are flowering plants, not algae, and they grow rooted in shallow sediment",
          "Meadows lock carbon away in their sediments, a store known as blue carbon",
          "Seagrass blades slow currents, so suspended particles settle and the water clears",
          "Manatees, green turtles and dugongs graze on seagrass",
        ],
      },
      {
        title: "Coral reefs",
        bullets: [
          "Reef-building corals host zooxanthellae, single-celled algae that supply energy through photosynthesis",
          "Corals deposit a calcium carbonate skeleton that builds the reef over centuries",
          "Coral bleaching occurs when the water warms about 1 degree Celsius above the normal summer maximum",
          "Bleached corals have expelled their algae and can starve if the stress lasts",
        ],
      },
      {
        title: "Tides and zonation",
        bullets: [
          "The intertidal zone lies between the high tide mark and the low tide mark",
          "Organisms in the upper intertidal must survive long periods of drying",
          "Barnacles and mussels cling to rock to resist wave action",
          "Tide pools hold water at low tide and shelter small animals",
        ],
      },
      {
        title: "Threats to the coast",
        bullets: [
          "Nutrient runoff from farms causes eutrophication, algal blooms and hypoxic dead zones",
          "Ocean acidification reduces the carbonate ions that corals and shellfish need to build shells and skeletons",
          "Coastal development removes mangroves and fills marshes",
          "Rising sea level squeezes marshes against seawalls",
        ],
      },
      {
        title: "Sandy beaches and dunes",
        bullets: [
          "Beaches are built from sand carried in by rivers and waves",
          "Dune grasses trap windblown sand and hold dunes in place with deep roots",
          "Ghost crabs and sand hoppers burrow to escape heat and drying",
          "Back-beach dunes act as a sand reserve during storms",
        ],
      },
      {
        title: "Rocky shores",
        bullets: [
          "Rocky shores are exposed to strong waves and large swings in temperature",
          "Species sort into bands: lichens and periwinkles high, mussels and barnacles in the middle, kelp below",
          "Sea stars prey on mussels and keep them from taking over the rock",
          "Tough shells and strong attachment help animals survive pounding surf",
        ],
      },
      {
        title: "Tidal flats",
        bullets: [
          "Tidal flats are broad areas of soft mud or sand that are bare at low tide",
          "Burrowing worms, clams and snails live in the sediment",
          "Shorebirds gather on flats to feed during migration",
          "Mud in flats is low in oxygen a few centimeters below the surface",
        ],
      },
      {
        title: "Waves and longshore drift",
        bullets: [
          "Waves that strike the shore at an angle push sand along the beach in a zigzag path",
          "The net movement of sand along the coast is called longshore drift",
          "Groynes built across a beach trap sand on one side and starve the beach beyond",
          "Waves are generated by wind blowing over open water",
        ],
      },
      {
        title: "Sediment and deltas",
        bullets: [
          "Rivers carry sediment to the coast and drop it where the current slows",
          "A delta forms where a river meets a quiet body of water and the sediment builds new land",
          "Dams trap sediment upstream, so deltas can shrink and sink",
          "Fine sediment clouds the water and reduces the light reaching seagrass and corals",
        ],
      },
      {
        title: "Salinity and life",
        bullets: [
          "Salinity is the amount of dissolved salt in water",
          "Animals that cannot regulate their body salts, such as sea stars, live only where salinity is steady",
          "Estuarine fish and crabs spend energy pumping salts to cope with change",
          "Salt-tolerant plants excrete salt through their leaves or store it in their tissues",
        ],
      },
      {
        title: "Coastal food webs",
        bullets: [
          "Phytoplankton and algae are the base of the coastal food web",
          "Dead plant material, or detritus, feeds snails, worms and crabs",
          "Small fish eat these invertebrates and are in turn eaten by larger fish and birds",
          "Filter feeders such as oysters clear particles from the water",
        ],
      },
      {
        title: "Storms and sea-level rise",
        bullets: [
          "A storm surge is a rise in sea level pushed onto land by a storm's winds",
          "Healthy dunes, marshes and reefs absorb part of a surge before it reaches buildings",
          "Rising seas flood low shores more often and let salt water creep into freshwater areas",
          "Where there is room, shores can migrate inland as the sea rises",
        ],
      },
      {
        title: "Key numbers",
        imageRows: [
          ["Great Barrier Reef", "about 2,300 km long, the largest reef system"],
          ["Coral reefs", "about 25% of marine species live on reefs"],
        ],
      },
      {
        title: "Protecting and restoring",
        bullets: [
          "The Ramsar Convention of 1971 is a treaty for the conservation of wetlands",
          "Marine protected areas limit fishing and development",
          "Restoration planting returns mangroves and seagrass to damaged shores",
        ],
      },
    ],
    webTitle: "Coastal Ecosystems: A Study Guide",
    webIntro:
      "Coastal ecosystems form a belt where land and ocean meet. This guide covers the main habitats, the stresses on them, and the ways people protect them.",
    webSections: [
      {
        heading: "Estuaries, marshes and the intertidal zone",
        paragraphs: [
          "An estuary forms where freshwater from a river mixes with seawater, so its salinity swings with the tides. Around its edges grow salt marshes. On Atlantic coasts the dominant plant is cordgrass, genus Spartina, which grows in bands set by how long the tide floods each patch of mud.",
          "Marshes act as nurseries: juvenile fish and shellfish shelter among the stems until they are large enough to move offshore. The intertidal zone, the strip of shore between the high tide mark and the low tide mark, is a harsher home, and its animals must cope with drying, waves and sudden changes in salinity.",
        ],
      },
      {
        heading: "Mangroves and seagrass",
        paragraphs: [
          "Mangrove trees grow along warm tropical shores. Their aerial roots, called pneumatophores, rise above the mud so that the tree can take in oxygen. The dense roots can cut wave energy by up to 70%, which makes mangrove belts a natural defense against storms.",
          "Seagrasses are flowering plants rather than algae. Their meadows store carbon in the sediment below them, a store known as blue carbon, and their blades slow the water so that it runs clear.",
        ],
      },
      {
        heading: "Coral reefs",
        paragraphs: [
          "Reef-building corals live in partnership with zooxanthellae, algae that carry out photosynthesis inside the coral tissue and pass energy to their host. When the water stays about 1 degree Celsius above the normal summer maximum, corals expel the algae in a process called bleaching.",
        ],
        table: [
          ["Great Barrier Reef", "About 2,300 km long; the largest reef system on Earth"],
          ["Coral reefs", "Home to about 25% of marine species"],
        ],
      },
      {
        heading: "Beaches, rocky shores and tidal flats",
        paragraphs: [
          "Sandy beaches are built from sediment carried in by rivers and waves. Dune grasses trap windblown sand and hold the dunes in place with deep roots, and the dunes act as a sand reserve during storms. Rocky shores are tougher. Species sort into bands, with lichens and periwinkles high on the rock, mussels and barnacles in the middle and kelp below. Sea stars prey on mussels and keep them from taking over the rock.",
          "Tidal flats are broad areas of soft mud or sand that are bare at low tide. Worms, clams and snails burrow in the sediment, and shorebirds gather on the flats to feed during migration.",
        ],
      },
      {
        heading: "Waves, sediment and deltas",
        paragraphs: [
          "Waves generated by wind strike the shore at an angle and push sand along the beach in a zigzag path. The net movement of sand along the coast is called longshore drift. Groynes built across a beach trap sand on one side and starve the beach beyond.",
          "Rivers drop their sediment where the current slows. A delta forms where a river meets quiet water and the sediment builds new land. Dams trap sediment upstream, so deltas can shrink and sink, and fine sediment that stays in the water clouds it and reduces the light reaching seagrass and corals.",
        ],
      },
      {
        heading: "Salinity and coastal food webs",
        paragraphs: [
          "Salinity is the amount of dissolved salt in water. Animals that cannot regulate their body salts, such as sea stars, live only where salinity is steady, while estuarine fish and crabs spend energy pumping salts to cope with change. Salt-tolerant plants excrete salt through their leaves or store it in their tissues.",
          "Phytoplankton and algae form the base of the coastal food web. Dead plant material, or detritus, feeds snails, worms and crabs, which are eaten by small fish and then by larger fish and birds. Filter feeders such as oysters clear particles from the water.",
        ],
      },
      {
        heading: "Storms and sea-level rise",
        paragraphs: [
          "A storm surge is a rise in sea level pushed onto land by a storm's winds. Healthy dunes, marshes and reefs absorb part of a surge before it reaches buildings. Rising seas flood low shores more often and let salt water creep into freshwater areas; where there is room, shores can migrate inland as the sea rises.",
        ],
      },
      {
        heading: "Threats and protection",
        paragraphs: [
          "Fertilizer carried to the sea feeds algal blooms. When the algae die and decay, bacteria use up the oxygen, a chain of events called eutrophication that can leave a hypoxic dead zone. Carbon dioxide absorbed by the ocean lowers its pH, and this acidification reduces the carbonate that corals need to build skeletons.",
          "The Ramsar Convention, signed in 1971, commits countries to protect wetlands. Marine protected areas and the replanting of mangroves and seagrass are the main tools for restoring damaged shores.",
        ],
      },
    ],
    topicList: [
      "Estuaries",
      "Salt marshes",
      "Mangrove forests",
      "Seagrass meadows",
      "Coral reefs and bleaching",
      "The intertidal zone",
      "Eutrophication and acidification",
      "Wetland protection and restoration",
      "Beaches and dunes",
      "Rocky shores and tidal flats",
      "Waves, longshore drift and deltas",
      "Salinity and coastal food webs",
      "Storms and sea-level rise",
    ],
  },
  {
    pack: "fill-in-quiz",
    deckTitle: "Renaissance Art",
    deckSubtitle: "ARTH 130 · Lecture 4",
    slides: [
      {
        title: "What was the Renaissance?",
        bullets: [
          "Renaissance means rebirth: a revival of the art and ideas of ancient Greece and Rome",
          "It began in Florence, Italy, in the early 1400s and spread across Europe",
          "Art moved from flat, symbolic images toward lifelike space and the human body",
        ],
      },
      {
        title: "Humanism and classical learning",
        bullets: [
          "Humanism put human potential and experience at the center of study",
          "Scholars recovered and copied classical texts, and artists studied Roman ruins and statues",
          "Artists began to sign their work and to be treated as thinkers rather than craftsmen",
        ],
      },
      {
        title: "Patrons: the Medici of Florence",
        bullets: [
          "The Medici family were bankers who ruled Florence for much of the 1400s",
          "They paid for churches, sculptures and paintings, and gave artists workshops and salaries",
          "Popes, dukes and merchant guilds were other major patrons",
        ],
      },
      {
        title: "Brunelleschi and the dome",
        bullets: [
          "Filippo Brunelleschi rediscovered linear perspective around 1415",
          "He designed the dome of Florence Cathedral, completed in 1436, without a wooden frame",
          "The dome is built from two shells, one inside the other",
        ],
      },
      {
        title: "Masaccio brings perspective to painting",
        bullets: [
          "Masaccio painted the Holy Trinity around 1427, the first painting to use linear perspective boldly",
          "Lines running to a single vanishing point make a painted chapel look like a real room",
          "His figures have weight and cast shadows",
        ],
      },
      {
        title: "Donatello and sculpture",
        bullets: [
          "Donatello cast a bronze David, the first free-standing nude statue since antiquity",
          "He worked in relief carving, using very shallow depth to suggest deep space",
        ],
      },
      {
        title: "Botticelli and mythology",
        bullets: [
          "Sandro Botticelli painted the Birth of Venus around 1485 for a Medici family villa",
          "The painting treats a pagan myth with graceful, flowing lines",
          "It is painted in tempera on canvas rather than on a wooden panel",
        ],
      },
      {
        title: "Leonardo da Vinci's methods",
        bullets: [
          "Leonardo used sfumato, a soft blending of tones without hard outlines",
          "He dissected bodies and filled notebooks with studies of anatomy, water and flight",
          "He used chiaroscuro, strong contrast of light and dark, to model form",
        ],
      },
      {
        title: "The Mona Lisa",
        bullets: [
          "The Mona Lisa hangs in the Louvre in Paris",
          "It is a portrait of a Florentine merchant's wife, painted in oil on a poplar panel",
          "The soft smile and hazy background are a famous example of sfumato",
        ],
      },
      {
        title: "Michelangelo and the Sistine Chapel",
        bullets: [
          "Michelangelo painted the Sistine Chapel ceiling between 1508 and 1512 for Pope Julius II",
          "It shows scenes from the Book of Genesis, including the Creation of Adam",
          "He thought of himself first as a sculptor and painted the ceiling on scaffolding",
        ],
      },
      {
        title: "Raphael and the High Renaissance",
        bullets: [
          "Raphael painted the School of Athens in the Vatican, showing ancient philosophers in a grand hall",
          "Plato and Aristotle stand at the center of the composition",
          "The High Renaissance valued balance, harmony and calm, ordered compositions",
        ],
      },
      {
        title: "Key numbers",
        imageRows: [
          ["Michelangelo's David", "marble statue, about 5.17 m tall"],
          ["The Last Supper", "painted by Leonardo in Milan, 1495 to 1498"],
        ],
      },
      {
        title: "The Northern Renaissance and oil paint",
        bullets: [
          "Jan van Eyck helped make oil paint the leading medium in Northern Europe",
          "Slow-drying oil allowed glowing glazes and fine detail",
          "Northern artists such as Albrecht Durer spread their prints across the continent",
        ],
      },
      {
        title: "The printing press",
        bullets: [
          "Johannes Gutenberg built a movable-type printing press in Mainz about 1450",
          "Prints and printed books spread images and ideas quickly and cheaply",
        ],
      },
      {
        title: "Workshops and training",
        bullets: [
          "Young artists trained as apprentices in a master's workshop, called a bottega",
          "Apprentices ground pigments, prepared panels and copied the master's drawings",
          "Fresco is painting on wet plaster, which dries into the wall",
        ],
      },
      {
        title: "Legacy",
        bullets: [
          "The Renaissance set the standards of realism and proportion taught in art academies for centuries",
          "After about 1520 Mannerist artists stretched and twisted the ideal forms of the High Renaissance",
        ],
      },
    ],
    webTitle: "Renaissance Art: A Study Guide",
    webIntro:
      "The Renaissance was a revival of classical art and learning that began in Italy. This guide covers the ideas, the patrons, the main artists and their techniques, and the spread of art north of the Alps.",
    webSections: [
      {
        heading: "Florence and the idea of rebirth",
        paragraphs: [
          "Renaissance means rebirth. It was a revival of the art and ideas of ancient Greece and Rome that began in Florence, Italy, in the early 1400s and spread across Europe. Art moved from flat, symbolic images toward lifelike space and the human body.",
          "Humanism put human potential and experience at the center of study. Scholars recovered and copied classical texts, and artists studied Roman ruins and statues. Artists began to sign their work and to be treated as thinkers rather than craftsmen.",
        ],
      },
      {
        heading: "Patrons and workshops",
        paragraphs: [
          "The Medici family were bankers who ruled Florence for much of the 1400s. They paid for churches, sculptures and paintings, and gave artists workshops and salaries. Popes, dukes and merchant guilds were other major patrons.",
          "Young artists trained as apprentices in a master's workshop, called a bottega. Apprentices ground pigments, prepared panels and copied the master's drawings. Fresco is painting on wet plaster, which dries into the wall.",
        ],
      },
      {
        heading: "Perspective and the early masters",
        paragraphs: [
          "Filippo Brunelleschi rediscovered linear perspective around 1415. He also designed the dome of Florence Cathedral, completed in 1436, without a wooden frame; it is built from two shells, one inside the other.",
          "Masaccio painted the Holy Trinity around 1427, the first painting to use linear perspective boldly. Lines running to a single vanishing point make a painted chapel look like a real room. Donatello cast a bronze David, the first free-standing nude statue since antiquity.",
          "Sandro Botticelli painted the Birth of Venus around 1485 for a Medici family villa. The painting treats a pagan myth with graceful, flowing lines.",
        ],
      },
      {
        heading: "Leonardo da Vinci",
        paragraphs: [
          "Leonardo used sfumato, a soft blending of tones without hard outlines, and chiaroscuro, strong contrast of light and dark, to model form. He dissected bodies and filled notebooks with studies of anatomy, water and flight.",
          "The Mona Lisa hangs in the Louvre in Paris. It is a portrait of a Florentine merchant's wife, painted in oil on a poplar panel, and its soft smile and hazy background are a famous example of sfumato.",
        ],
      },
      {
        heading: "Michelangelo and Raphael",
        paragraphs: [
          "Michelangelo painted the Sistine Chapel ceiling between 1508 and 1512 for Pope Julius II. It shows scenes from the Book of Genesis, including the Creation of Adam. He thought of himself first as a sculptor.",
          "Raphael painted the School of Athens in the Vatican, showing ancient philosophers in a grand hall with Plato and Aristotle at the center. The High Renaissance valued balance, harmony and calm, ordered compositions.",
        ],
        table: [
          ["Michelangelo's David", "Marble statue, about 5.17 m tall"],
          ["The Last Supper", "Painted by Leonardo in Milan, 1495 to 1498"],
        ],
      },
      {
        heading: "North of the Alps and the printing press",
        paragraphs: [
          "Jan van Eyck helped make oil paint the leading medium in Northern Europe. Slow-drying oil allowed glowing glazes and fine detail, and Northern artists such as Albrecht Durer spread their prints across the continent.",
          "Johannes Gutenberg built a movable-type printing press in Mainz about 1450. Prints and printed books spread images and ideas quickly and cheaply.",
        ],
      },
      {
        heading: "Legacy",
        paragraphs: [
          "The Renaissance set the standards of realism and proportion taught in art academies for centuries. After about 1520 Mannerist artists stretched and twisted the ideal forms of the High Renaissance.",
        ],
      },
    ],
    topicList: [
      "The Renaissance and the revival of classical ideas",
      "Humanism and classical learning",
      "Patrons: the Medici of Florence",
      "Brunelleschi and linear perspective",
      "Masaccio and perspective in painting",
      "Donatello and Renaissance sculpture",
      "Botticelli and mythological painting",
      "Leonardo da Vinci's techniques",
      "The Mona Lisa",
      "Michelangelo and the Sistine Chapel",
      "Raphael and the High Renaissance",
      "Famous works: dimensions and dates",
      "The Northern Renaissance and oil painting",
      "The printing press",
      "Workshops, apprenticeship and fresco",
      "Legacy and Mannerism",
    ],
  },
  {
    pack: "essay-exam",
    deckTitle: "Ocean Currents and Climate",
    deckSubtitle: "OCEA 150 · Lecture 9",
    slides: [
      {
        title: "Why the oceans matter for climate",
        bullets: [
          "The oceans cover about 71 percent of Earth's surface and store most of the heat added to the climate system",
          "Water holds about four times as much heat per kilogram as air",
          "Currents move that heat from the tropics toward the poles",
        ],
      },
      {
        title: "Surface currents and the wind",
        bullets: [
          "Surface currents are driven mainly by the prevailing winds: the trade winds and the westerlies",
          "Currents reach down only a few hundred meters",
          "The Earth's rotation bends moving water, an effect called the Coriolis effect",
        ],
      },
      {
        title: "Gyres",
        bullets: [
          "Each major ocean basin has a large circular system of currents called a gyre",
          "Gyres turn clockwise in the Northern Hemisphere and counterclockwise in the Southern Hemisphere",
          "Floating debris collects at the calm center of a gyre, as in the Great Pacific Garbage Patch",
        ],
      },
      {
        title: "The Gulf Stream",
        bullets: [
          "The Gulf Stream carries warm water from the Gulf of Mexico north along the US coast and across the Atlantic",
          "At its strongest it carries about 30 million cubic meters of water per second",
          "It warms the climate of western Europe by several degrees compared with the same latitude elsewhere",
        ],
      },
      {
        title: "Western boundary currents",
        bullets: [
          "Warm, narrow, fast currents run along the western edge of each ocean basin, such as the Kuroshio off Japan",
          "Cold, broad, slow currents return along the eastern edge, such as the California Current",
        ],
      },
      {
        title: "Thermohaline circulation",
        bullets: [
          "Thermohaline circulation is driven by differences in water density, which depends on temperature and salinity",
          "Cold, salty water is dense and sinks in the North Atlantic and near Antarctica",
          "The slow deep flow is often called the global conveyor belt",
        ],
      },
      {
        title: "How long the conveyor belt takes",
        bullets: [
          "A parcel of water takes roughly 1,000 years to complete one circuit of the global conveyor belt",
          "Deep water that sinks in the North Atlantic flows south, then east around Antarctica, then rises in the Indian and Pacific oceans",
        ],
      },
      {
        title: "Upwelling",
        bullets: [
          "Upwelling brings cold, nutrient-rich water from depth to the surface",
          "It is strongest along the west coasts of continents, where winds push surface water offshore",
          "Upwelling zones support some of the richest fisheries in the world, such as the coast of Peru",
        ],
      },
      {
        title: "El Nino and La Nina",
        bullets: [
          "During El Nino the trade winds weaken and warm water spreads east across the Pacific",
          "El Nino events return every two to seven years",
          "La Nina is the opposite phase, with stronger trade winds and cooler surface water in the eastern Pacific",
        ],
      },
      {
        title: "Effects of El Nino",
        bullets: [
          "El Nino shuts down upwelling off Peru and collapses the anchovy catch",
          "It brings heavy rain to the west coast of South America and drought to Indonesia and Australia",
          "Global average temperature rises slightly in an El Nino year",
        ],
      },
      {
        title: "The ocean and the carbon cycle",
        bullets: [
          "The oceans have absorbed roughly 25 percent of the carbon dioxide people have emitted",
          "Cold water dissolves more carbon dioxide than warm water, so polar seas are a major carbon sink",
          "Dissolved carbon dioxide forms carbonic acid, which lowers the pH of seawater: ocean acidification",
        ],
      },
      {
        title: "Key numbers",
        imageRows: [
          ["Mid-Atlantic overturning", "about 17 million cubic meters per second"],
          ["Antarctic Circumpolar Current", "the largest current, about 135 million cubic meters per second"],
        ],
      },
      {
        title: "Sea level and thermal expansion",
        bullets: [
          "Warming water expands, and thermal expansion has caused about a third of recent sea-level rise",
          "Melting land ice, including Greenland and Antarctica, supplies most of the rest",
        ],
      },
      {
        title: "Arctic sea ice and the albedo effect",
        bullets: [
          "Sea ice reflects most sunlight, but open water absorbs it; this is the ice-albedo feedback",
          "Summer Arctic sea ice has shrunk by about 13 percent per decade since satellite records began in 1979",
          "More absorbed heat melts more ice, which speeds warming in the Arctic",
        ],
      },
      {
        title: "Could the conveyor belt slow down?",
        bullets: [
          "Fresh water from melting Greenland ice makes North Atlantic surface water less dense and slows sinking",
          "Measurements suggest the Atlantic overturning has weakened over recent decades",
          "A strong slowdown would cool northwestern Europe and shift tropical rain belts",
        ],
      },
      {
        title: "Monitoring the oceans",
        bullets: [
          "The Argo program has deployed about 4,000 profiling floats that dive to 2,000 meters and report temperature and salinity",
          "Satellites measure sea-surface height and temperature across the whole globe",
        ],
      },
      {
        title: "Summary",
        bullets: [
          "Currents redistribute heat; gyres, boundary currents and the conveyor belt work at different depths and speeds",
          "The oceans buffer climate change by absorbing heat and carbon, at the cost of warming, acidification and sea-level rise",
        ],
      },
    ],
    webTitle: "Ocean Currents and Climate: A Study Guide",
    webIntro:
      "The oceans store heat, move it around the planet and absorb carbon dioxide. This guide covers surface currents, deep circulation, the El Nino cycle and what ocean change means for climate.",
    webSections: [
      {
        heading: "Heat storage and surface currents",
        paragraphs: [
          "The oceans cover about 71 percent of Earth's surface and store most of the heat added to the climate system. Water holds about four times as much heat per kilogram as air, and currents move that heat from the tropics toward the poles.",
          "Surface currents are driven mainly by the prevailing winds: the trade winds and the westerlies. They reach down only a few hundred meters, and the Earth's rotation bends them, an effect called the Coriolis effect.",
          "Each major ocean basin has a large circular system of currents called a gyre. Gyres turn clockwise in the Northern Hemisphere and counterclockwise in the Southern Hemisphere, and floating debris collects at the calm center of a gyre, as in the Great Pacific Garbage Patch.",
        ],
      },
      {
        heading: "The Gulf Stream and boundary currents",
        paragraphs: [
          "The Gulf Stream carries warm water from the Gulf of Mexico north along the US coast and across the Atlantic. At its strongest it carries about 30 million cubic meters of water per second, and it warms the climate of western Europe by several degrees compared with the same latitude elsewhere.",
          "Warm, narrow, fast currents run along the western edge of each ocean basin, such as the Kuroshio off Japan. Cold, broad, slow currents return along the eastern edge, such as the California Current.",
        ],
      },
      {
        heading: "The global conveyor belt",
        paragraphs: [
          "Thermohaline circulation is driven by differences in water density, which depends on temperature and salinity. Cold, salty water is dense and sinks in the North Atlantic and near Antarctica; the slow deep flow is often called the global conveyor belt.",
          "A parcel of water takes roughly 1,000 years to complete one circuit of the conveyor belt. Deep water that sinks in the North Atlantic flows south, then east around Antarctica, then rises in the Indian and Pacific oceans.",
          "Upwelling brings cold, nutrient-rich water from depth to the surface. It is strongest along the west coasts of continents, where winds push surface water offshore, and it supports some of the richest fisheries in the world, such as the coast of Peru.",
        ],
        table: [
          ["Mid-Atlantic overturning", "About 17 million cubic meters per second"],
          ["Antarctic Circumpolar Current", "The largest current, about 135 million cubic meters per second"],
        ],
      },
      {
        heading: "El Nino and La Nina",
        paragraphs: [
          "During El Nino the trade winds weaken and warm water spreads east across the Pacific. El Nino events return every two to seven years. La Nina is the opposite phase, with stronger trade winds and cooler surface water in the eastern Pacific.",
          "El Nino shuts down upwelling off Peru and collapses the anchovy catch. It brings heavy rain to the west coast of South America and drought to Indonesia and Australia, and global average temperature rises slightly in an El Nino year.",
        ],
      },
      {
        heading: "Carbon, ice and sea level",
        paragraphs: [
          "The oceans have absorbed roughly 25 percent of the carbon dioxide people have emitted. Cold water dissolves more carbon dioxide than warm water, so polar seas are a major carbon sink. Dissolved carbon dioxide forms carbonic acid, which lowers the pH of seawater: ocean acidification.",
          "Warming water expands, and thermal expansion has caused about a third of recent sea-level rise; melting land ice, including Greenland and Antarctica, supplies most of the rest.",
          "Sea ice reflects most sunlight, but open water absorbs it; this is the ice-albedo feedback. Summer Arctic sea ice has shrunk by about 13 percent per decade since satellite records began in 1979, and more absorbed heat melts more ice, which speeds warming in the Arctic.",
        ],
      },
      {
        heading: "A slowing conveyor belt, and how we watch it",
        paragraphs: [
          "Fresh water from melting Greenland ice makes North Atlantic surface water less dense and slows sinking. Measurements suggest the Atlantic overturning has weakened over recent decades, and a strong slowdown would cool northwestern Europe and shift tropical rain belts.",
          "The Argo program has deployed about 4,000 profiling floats that dive to 2,000 meters and report temperature and salinity, and satellites measure sea-surface height and temperature across the whole globe.",
        ],
      },
    ],
    topicList: [
      "Why the oceans matter for climate",
      "Surface currents and the wind",
      "Gyres",
      "The Gulf Stream",
      "Western boundary currents",
      "Thermohaline circulation",
      "The timescale of the global conveyor belt",
      "Upwelling and fisheries",
      "El Nino and La Nina",
      "Effects of El Nino",
      "The ocean and the carbon cycle",
      "Current strengths: key numbers",
      "Sea level and thermal expansion",
      "Arctic sea ice and the albedo effect",
      "Could the conveyor belt slow down?",
      "Monitoring the oceans",
    ],
  },
  {
    pack: "code-reading",
    deckTitle: "Graph Algorithms",
    deckSubtitle: "CS 210 · Lecture 12",
    slides: [
      {
        title: "What a graph is",
        bullets: [
          "A graph is a set of vertices joined by edges",
          "Edges can be undirected or directed",
          "A weighted graph gives each edge a number, such as a distance or a cost",
        ],
      },
      {
        title: "Representing a graph",
        bullets: [
          "An adjacency list keeps, for each vertex, a list of its neighbors and uses space proportional to V + E",
          "An adjacency matrix keeps a table with one cell per pair of vertices and uses V squared space",
          "Sparse graphs, with few edges, are usually stored as adjacency lists",
        ],
      },
      {
        title: "Breadth-first search",
        bullets: [
          "Breadth-first search explores a graph in layers, starting from a source vertex",
          "It uses a queue: visit the vertex at the front, then add its unvisited neighbors to the back",
          "Vertices are visited in order of their distance from the source",
        ],
      },
      {
        title: "Running time of breadth-first search",
        bullets: [
          "Each vertex enters the queue at most once, and each edge is examined a constant number of times",
          "With an adjacency list, breadth-first search takes O(V + E) time",
        ],
      },
      {
        title: "Shortest paths in unweighted graphs",
        bullets: [
          "In an unweighted graph, breadth-first search finds a shortest path, counted in edges, to every reachable vertex",
          "Store a parent pointer for each vertex and walk the pointers back from the target to recover the path",
        ],
      },
      {
        title: "Depth-first search",
        bullets: [
          "Depth-first search goes as deep as it can along each branch before it backtracks",
          "It is written recursively, or with an explicit stack",
          "Unlike breadth-first search, it does not find shortest paths",
        ],
      },
      {
        title: "Discovery and finish times",
        bullets: [
          "Depth-first search stamps each vertex with a discovery time, when it is first reached",
          "It also stamps a finish time, when all of the vertex's neighbors have been explored",
          "Edges are classed as tree edges, back edges, forward edges and cross edges from these times",
        ],
      },
      {
        title: "Depth-first search applications",
        bullets: [
          "Finding the connected components of an undirected graph",
          "Detecting cycles",
          "Computing a topological order of a directed graph",
        ],
      },
      {
        title: "Topological sort",
        bullets: [
          "A topological order lists the vertices so that every edge points forward",
          "It exists only for a directed acyclic graph, called a DAG",
          "Run depth-first search and list the vertices in decreasing order of finish time",
        ],
      },
      {
        title: "Finding cycles",
        bullets: [
          "In a directed graph, a back edge found during depth-first search means there is a cycle",
          "In an undirected graph, an edge to an already visited vertex other than the parent means a cycle",
        ],
      },
      {
        title: "Dijkstra's algorithm",
        bullets: [
          "Edsger Dijkstra published his shortest-path algorithm in 1959",
          "It finds the shortest paths from one source in a weighted graph",
          "It is a greedy algorithm: it always finishes the closest unfinished vertex next, using a priority queue",
        ],
      },
      {
        title: "How Dijkstra's algorithm works",
        bullets: [
          "Set the distance of the source to 0 and every other distance to infinity",
          "Repeatedly remove the vertex with the smallest distance from the priority queue",
          "Relax each of its edges: if going through this vertex gives a shorter route, update the neighbor's distance",
        ],
      },
      {
        title: "Negative edge weights",
        bullets: [
          "Dijkstra's algorithm fails when an edge weight is negative, because a finished vertex may later get a shorter route",
          "Use the Bellman-Ford algorithm instead; it also detects negative cycles",
        ],
      },
      {
        title: "Key numbers",
        imageRows: [
          ["Dijkstra with a binary heap", "O((V + E) log V)"],
          ["Floyd-Warshall (all pairs)", "O(V cubed)"],
        ],
      },
      {
        title: "Choosing a graph algorithm",
        bullets: [
          "Unweighted shortest paths: breadth-first search",
          "Weighted shortest paths with no negative edges: Dijkstra's algorithm",
          "Ordering tasks that depend on each other: topological sort",
        ],
      },
      {
        title: "Graphs on a grid",
        bullets: [
          "A maze or game map is a graph whose vertices are cells and whose edges join neighboring cells",
          "Breadth-first search gives the shortest route through a maze with equal step costs",
          "Give each cell type a cost, such as mud or road, and use Dijkstra's algorithm",
        ],
      },
      {
        title: "Summary",
        bullets: [
          "Breadth-first search and depth-first search both visit every vertex and edge once; the order differs",
          "Dijkstra's algorithm extends breadth-first search to weighted edges, as long as no weight is negative",
        ],
      },
    ],
    webTitle: "Graph Algorithms: A Study Guide",
    webIntro:
      "Graphs model maps, networks and dependencies. This guide covers how to store a graph, the two basic searches, and how to find shortest paths.",
    webSections: [
      {
        heading: "Graphs and how to store them",
        paragraphs: [
          "A graph is a set of vertices joined by edges. Edges can be undirected or directed, and a weighted graph gives each edge a number, such as a distance or a cost.",
          "An adjacency list keeps, for each vertex, a list of its neighbors and uses space proportional to V + E. An adjacency matrix keeps a table with one cell per pair of vertices and uses V squared space. Sparse graphs, with few edges, are usually stored as adjacency lists.",
        ],
      },
      {
        heading: "Breadth-first search",
        paragraphs: [
          "Breadth-first search explores a graph in layers, starting from a source vertex. It uses a queue: visit the vertex at the front, then add its unvisited neighbors to the back, so vertices are visited in order of their distance from the source.",
          "Each vertex enters the queue at most once and each edge is examined a constant number of times, so with an adjacency list breadth-first search takes O(V + E) time.",
          "In an unweighted graph, breadth-first search finds a shortest path, counted in edges, to every reachable vertex. Store a parent pointer for each vertex and walk the pointers back from the target to recover the path.",
          "A maze or game map is a graph whose vertices are cells and whose edges join neighboring cells; breadth-first search gives the shortest route through a maze with equal step costs.",
        ],
      },
      {
        heading: "Depth-first search",
        paragraphs: [
          "Depth-first search goes as deep as it can along each branch before it backtracks. It is written recursively, or with an explicit stack, and unlike breadth-first search it does not find shortest paths.",
          "It stamps each vertex with a discovery time, when the vertex is first reached, and a finish time, when all of its neighbors have been explored. Edges are classed as tree edges, back edges, forward edges and cross edges from these times.",
        ],
        list: [
          "Finding the connected components of an undirected graph",
          "Detecting cycles",
          "Computing a topological order of a directed graph",
        ],
      },
      {
        heading: "Topological order and cycles",
        paragraphs: [
          "A topological order lists the vertices so that every edge points forward. It exists only for a directed acyclic graph, called a DAG. Run depth-first search and list the vertices in decreasing order of finish time.",
          "In a directed graph, a back edge found during depth-first search means there is a cycle. In an undirected graph, an edge to an already visited vertex other than the parent means a cycle.",
        ],
      },
      {
        heading: "Dijkstra's algorithm",
        paragraphs: [
          "Edsger Dijkstra published his shortest-path algorithm in 1959. It finds the shortest paths from one source in a weighted graph. It is a greedy algorithm: it always finishes the closest unfinished vertex next, using a priority queue.",
          "Set the distance of the source to 0 and every other distance to infinity. Repeatedly remove the vertex with the smallest distance from the priority queue, then relax each of its edges: if going through this vertex gives a shorter route, update the neighbor's distance. Give each grid cell type a cost, such as mud or road, to use it on a map.",
          "Dijkstra's algorithm fails when an edge weight is negative, because a finished vertex may later get a shorter route. Use the Bellman-Ford algorithm instead; it also detects negative cycles.",
        ],
        table: [
          ["Dijkstra with a binary heap", "O((V + E) log V)"],
          ["Floyd-Warshall (all pairs)", "O(V cubed)"],
        ],
      },
    ],
    topicList: [
      "What a graph is",
      "Representing a graph",
      "Breadth-first search",
      "Running time of breadth-first search",
      "Shortest paths in unweighted graphs",
      "Depth-first search",
      "Discovery and finish times",
      "Depth-first search applications",
      "Topological sort",
      "Finding cycles",
      "Dijkstra's algorithm",
      "How Dijkstra's algorithm works",
      "Negative edge weights",
      "Algorithm running times: key numbers",
      "Choosing a graph algorithm",
      "Graphs on a grid",
    ],
  },
];

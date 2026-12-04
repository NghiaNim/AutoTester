/** Sample finals for the topical-final pack: topic sections, six multiple-choice questions and one multi-part short answer each. Subject: introductory microeconomics. Typeset with LaTeX. */

export type TopicalMc = { stem: string; options: [string, string, string, string] };
export type TopicalShort = { stem: string; parts: [string, string] };
export type TopicalSection = { topic: string; mc: TopicalMc[]; short: TopicalShort };
export type TopicalExam = { file: string; exam: string; term: string; sections: TopicalSection[] };

export const TOPICAL_COURSE = "ECON 101 --- Principles of Microeconomics";
export const TOPICAL_MINUTES = 60;
/** Points of the six multiple-choice questions of every section, in order. */
export const TOPICAL_MC_POINTS = [1, 1, 1, 1, 2, 2];
export const TOPICAL_PART_POINTS: [number, number] = [2, 3];
export const TOPICAL_SECTION_POINTS = TOPICAL_MC_POINTS.reduce((a, b) => a + b, 0) + TOPICAL_PART_POINTS[0] + TOPICAL_PART_POINTS[1];
export const TOPICAL_TOTAL_POINTS = TOPICAL_SECTION_POINTS * 3;
export const TOPICAL_INSTRUCTIONS =
  "This exam has two kinds of questions: multiple choice and short answer. For each multiple-choice question, choose the ONE best answer and circle its letter. Answer each part of a short-answer question in the box beneath it. There is no penalty for wrong answers, so answer every question. No calculators or notes.";

const m = (stem: string, a: string, b: string, c: string, d: string): TopicalMc => ({ stem, options: [a, b, c, d] });
const s = (stem: string, a: string, b: string): TopicalShort => ({ stem, parts: [a, b] });

export const TOPICAL_EXAMS: TopicalExam[] = [
  {
    file: "final-fall.pdf",
    exam: "Final Exam",
    term: "Fall",
    sections: [
      {
        topic: "Supply and Demand",
        mc: [
          m("According to the law of demand, when the price of a good rises, the quantity demanded:", "Rises", "Falls", "Stays the same", "Becomes unpredictable"),
          m("Which event shifts the demand curve for coffee to the right?", "A fall in the price of coffee", "A rise in the price of tea, a substitute", "A rise in the price of coffee beans", "A new, cheaper roasting machine"),
          m("A good for which demand falls as consumer income rises is called a(n):", "Normal good", "Giffen complement", "Inferior good", "Public good"),
          m("The market equilibrium price is the price at which:", "Quantity supplied equals quantity demanded", "Producers earn zero profit", "Consumers buy the most possible", "The government is satisfied"),
          m("A harvest failure reduces the supply of wheat while demand is unchanged. In the wheat market:", "Price rises and quantity falls", "Price falls and quantity rises", "Price and quantity both rise", "Price and quantity both fall"),
          m("The government sets a price ceiling below the equilibrium price. The result is a:", "Surplus", "Shortage", "Rise in supply", "Fall in demand"),
        ],
        short: s("The market for bicycles is initially in equilibrium.", "Explain what happens to the equilibrium price of bicycles if the price of gasoline rises sharply.", "Draw and describe the supply and demand diagram for the bicycle market that shows the change, and state what happens to the equilibrium quantity."),
      },
      {
        topic: "Elasticity",
        mc: [
          m("Price elasticity of demand measures how much the quantity demanded responds to a change in:", "Income", "Price", "Tastes", "The price of substitutes"),
          m("Demand is elastic when the absolute value of the price elasticity is:", "Less than 1", "Equal to 0", "Greater than 1", "Exactly 1 at every price"),
          m("Which good is likely to have the most inelastic demand?", "A particular brand of cereal", "Insulin for a diabetic patient", "A restaurant meal", "A vacation cruise"),
          m("If a firm raises its price and total revenue falls, demand for its product must be:", "Elastic", "Inelastic", "Unit elastic", "Perfectly inelastic"),
          m("The price of a good rises from $10 to $12 and the quantity demanded falls from 100 to 90. Using the simple percentage method, the price elasticity of demand is:", "0.5", "1.0", "2.0", "10"),
          m("A 10 percent rise in income raises the quantity demanded of a good by 15 percent. The good is:", "An inferior good", "A normal good and a necessity", "A luxury good", "A perfect substitute"),
        ],
        short: s("A city raises the fare on its subway from $2.00 to $2.50 and ridership falls from 1,000 to 900 riders per day.", "Calculate the price elasticity of demand using the simple percentage method. Show your work.", "State whether demand is elastic or inelastic and explain what happened to the city's total fare revenue."),
      },
      {
        topic: "Costs and Perfect Competition",
        mc: [
          m("A cost that does not change with the quantity produced is a:", "Variable cost", "Marginal cost", "Fixed cost", "Opportunity cost"),
          m("Marginal cost is the change in total cost from producing:", "One more unit of output", "The first unit of output", "All units of output", "One less hour of labor"),
          m("Which is NOT a characteristic of a perfectly competitive market?", "Many small sellers", "Identical products", "Free entry and exit", "Sellers that set their own price"),
          m("A perfectly competitive firm maximizes profit by producing the quantity at which:", "Price equals average fixed cost", "Marginal revenue equals marginal cost", "Total revenue is largest", "Average total cost is largest"),
          m("A competitive firm sells each unit for $8. At its current output its marginal cost is $10. To raise profit the firm should:", "Raise its price", "Increase output", "Decrease output", "Keep output unchanged"),
          m("In the long run, a perfectly competitive industry earning positive economic profits will see:", "Exit of firms until profit is zero", "Entry of firms until profit is zero", "Higher prices for every firm", "No change"),
        ],
        short: s("A competitive firm sells its output at a market price of $12 per unit. It produces 50 units; its total cost is $450.", "Calculate the firm's total revenue and economic profit.", "Explain why the firm should keep producing in the short run only if price covers average variable cost, and say what the firm does if it does not."),
      },
    ],
  },
  {
    file: "final-spring.pdf",
    exam: "Final Exam",
    term: "Spring",
    sections: [
      {
        topic: "Consumer Choice",
        mc: [
          m("Utility is best defined as:", "The money a good costs", "The satisfaction a consumer gets from consumption", "The usefulness of a good to society", "The number of goods consumed"),
          m("Diminishing marginal utility means that as a consumer eats more pizza in one sitting, the:", "Total utility falls at once", "Added satisfaction from each slice falls", "Price of pizza falls", "Budget line shifts inward"),
          m("A consumer's budget constraint shows:", "All bundles the consumer can afford", "The bundles the consumer prefers", "The consumer's total utility", "The price of the cheaper good"),
          m("A rise in the price of one good, with income and the other price fixed, makes the budget line:", "Shift outward in parallel", "Shift inward in parallel", "Rotate inward on the axis of that good", "Disappear"),
          m("A consumer maximizes utility when the ratio of marginal utility to price is:", "Highest for the cheapest good", "Equal across all goods purchased", "Zero for every good", "Smaller for the preferred good"),
          m("When the price of a good falls, the substitution effect causes the consumer to buy:", "Less of it, because it is cheaper", "More of it, because it is relatively cheaper", "The same amount of it", "More of the other good"),
        ],
        short: s("Maria has $30 a week to spend on movie tickets at $10 each and snacks at $5 each.", "List three bundles of tickets and snacks that lie on her budget line.", "Describe what happens to her budget line if the price of a ticket falls to $5, and name one bundle she can now afford that she could not before."),
      },
      {
        topic: "Production and Costs",
        mc: [
          m("The short run is a period in which:", "No inputs can be changed", "At least one input is fixed", "All inputs are variable", "Prices cannot change"),
          m("The law of diminishing marginal returns says that, holding other inputs fixed, adding more of one input eventually:", "Raises output by larger amounts", "Raises output by smaller amounts", "Lowers the price of output", "Raises fixed costs"),
          m("Average total cost equals:", "Total cost divided by output", "Marginal cost divided by output", "Total revenue minus total cost", "Fixed cost plus marginal cost"),
          m("When marginal cost is below average total cost, average total cost is:", "Rising", "Falling", "At its maximum", "Equal to marginal cost"),
          m("A firm doubles all its inputs and output more than doubles. The firm experiences:", "Diseconomies of scale", "Constant returns to scale", "Economies of scale", "Diminishing returns"),
          m("A firm produces 20 units at a total cost of $400 and 21 units at a total cost of $430. The marginal cost of the 21st unit is:", "$20", "$30", "$410", "$430"),
        ],
        short: s("A bakery's fixed cost is $200 per day and each loaf adds $2 of variable cost. It bakes 100 loaves a day.", "Calculate the bakery's total cost and average total cost per loaf.", "Explain what happens to average total cost as the bakery bakes more loaves and why."),
      },
      {
        topic: "Monopoly and Market Power",
        mc: [
          m("Which is the key feature of a monopoly?", "Many sellers", "A single seller with no close substitutes", "Free entry", "A product that is identical across sellers"),
          m("Which is a common barrier to entry?", "Low start-up costs", "Control of a key resource", "Many buyers", "Advertising by new firms"),
          m("Compared with a competitive market, a monopoly typically charges a:", "Lower price and produces more", "Higher price and produces less", "Higher price and produces more", "Lower price and produces less"),
          m("A monopolist maximizes profit at the quantity where:", "Price equals marginal cost", "Marginal revenue equals marginal cost", "Average cost is lowest", "Total revenue is largest"),
          m("A monopolist's marginal revenue is less than its price because to sell one more unit the firm must:", "Lower the price on all units it sells", "Raise its costs", "Hire more workers", "Advertise"),
          m("The deadweight loss of monopoly arises because the monopolist:", "Earns profit", "Produces less than the efficient quantity", "Sets price below cost", "Has many competitors"),
        ],
        short: s("A local water company is the only supplier in a town and faces a downward-sloping demand curve.", "Explain why the company's marginal revenue curve lies below its demand curve.", "Describe the deadweight loss from this monopoly and name one policy a government could use in response."),
      },
    ],
  },
  {
    file: "final-summer.pdf",
    exam: "Final Exam",
    term: "Summer",
    sections: [
      {
        topic: "Markets and Efficiency",
        mc: [
          m("Consumer surplus is the difference between:", "What buyers are willing to pay and what they pay", "Price and marginal cost", "Revenue and cost", "Supply and demand"),
          m("Producer surplus is the difference between:", "Price and the cost of production", "Price and the buyer's willingness to pay", "Revenue and profit", "Fixed and variable cost"),
          m("A market is efficient when it:", "Maximizes total surplus", "Maximizes the price", "Gives equal surplus to buyers and sellers", "Has no government"),
          m("A tax on sellers of a good is paid by:", "Sellers only", "Buyers only", "Both buyers and sellers", "Neither, because sellers pass it on to the government"),
          m("A tax is borne mostly by the side of the market that is:", "More inelastic", "More elastic", "Larger", "Smaller"),
          m("A tax on a good creates a deadweight loss because it:", "Raises government revenue", "Reduces the quantity traded below the efficient level", "Raises both supply and demand", "Lowers consumer income"),
        ],
        short: s("The government imposes a $1 per unit tax on sellers of ice cream. Before the tax, the equilibrium price was $4.", "Explain how the tax affects the price paid by buyers, the price received by sellers and the quantity sold.", "Using a supply and demand diagram, identify the area that represents the deadweight loss."),
      },
      {
        topic: "Externalities and Public Goods",
        mc: [
          m("An externality is:", "A cost or benefit that falls on a bystander", "A tax on production", "A price set above equilibrium", "Profit earned by a firm"),
          m("A factory's smoke harms nearby residents and the factory ignores the harm. This is a:", "Positive externality", "Negative externality", "Public good", "Free-rider problem"),
          m("With a negative externality in production, the market quantity is:", "Equal to the efficient quantity", "Greater than the efficient quantity", "Less than the efficient quantity", "Zero"),
          m("A good that is non-excludable and non-rival is a:", "Private good", "Club good", "Public good", "Normal good"),
          m("Which is the best example of the free-rider problem?", "A shopper who buys two items for the price of one", "A resident who enjoys a neighborhood fireworks show without helping to pay for it", "A firm that charges a high price", "A worker who earns overtime"),
          m("A tax equal to the external cost per unit, imposed on the producer, is called a:", "Corrective (Pigouvian) tax", "Price ceiling", "Subsidy", "Lump-sum tax"),
        ],
        short: s("A paper mill dumps waste into a river, harming a fishing town downstream.", "Explain why the quantity of paper produced in an unregulated market is too high from society's point of view.", "Describe one policy the government could use to correct the problem and explain how it works."),
      },
      {
        topic: "Oligopoly and Game Theory",
        mc: [
          m("An oligopoly is a market with:", "Many sellers of identical goods", "A few interdependent sellers", "A single seller", "Free entry and exit"),
          m("A cartel is a group of firms that:", "Compete on price", "Agree to restrict output and raise price", "Merge into one firm", "Are owned by the government"),
          m("A Nash equilibrium occurs when each player's strategy is:", "The best for all players together", "The best response to the other players' strategies", "Chosen at random", "Cooperative"),
          m("In the prisoners' dilemma, each player has an incentive to:", "Cooperate whatever the other does", "Defect whatever the other does", "Do nothing", "Collude openly"),
          m("Cartels tend to be unstable because each member:", "Gains by secretly producing more than its quota", "Has no market power", "Faces perfect competition", "Pays higher taxes"),
          m("Two airlines each choose a high or a low fare. Each earns the most when it charges low and the other charges high, but both earn more at (high, high) than at (low, low). The Nash equilibrium is:", "(High, high)", "(Low, low)", "(High, low)", "There is none"),
        ],
        short: s("Two gas stations on the same corner each choose either a high price or a low price. Each earns $50 if both charge high, $20 if both charge low, $70 for the low-price station and $10 for the high-price station if prices differ.", "Write the payoff table for the game and identify any dominant strategy.", "Find the Nash equilibrium and explain why the stations do not both choose the high price."),
      },
    ],
  },
];

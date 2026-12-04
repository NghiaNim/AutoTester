/** Three Python exams: six code-reading questions, six multiple-choice questions and two "explain the bug" questions each. */

export const CODE_COURSE = "CS 110 - Introduction to Programming in Python";
export const CODE_MINUTES = 50;
export const CODE_TOTAL_POINTS = 42;
export const CODE_INSTRUCTIONS =
  "Answer every question on this paper. All code is Python 3 and runs exactly as printed. For Section 1 write what the program prints in the box beside it. No notes, books or computers.";

export type CodeQuestion = {
  prompt: string;
  code: string[];
  /** What the snippet prints on a real Python 3, checked by tests/fixtures.test.ts. */
  output: string;
};
export type ChoiceQuestion = { stem: string; options: [string, string, string, string]; answer: "A" | "B" | "C" | "D" };
export type BugQuestion = {
  prompt: string;
  code: string[];
  /** The last line of what Python reports (or prints) when the snippet runs. */
  result: string;
};
export type CodeExam = {
  file: string;
  title: string;
  term: string;
  code: CodeQuestion[];
  choice: ChoiceQuestion[];
  bugs: BugQuestion[];
};

const PRINTS = "What does this code print?";

export const CODE_EXAMS: CodeExam[] = [
  {
    file: "exam-1-lists-and-dicts.pdf",
    title: "Midterm Examination",
    term: "Fall term",
    code: [
      {
        prompt: PRINTS,
        code: [
          "nums = [10, 20, 30, 40, 50, 60]",
          "a = nums[1:5]",
          "b = nums[::-2]",
          "c = nums[-3:]",
          "a[0] = 99",
          "print(a)",
          "print(b)",
          "print(c)",
          "print(nums[1])",
        ],
        output: "[99, 30, 40, 50]\n[60, 40, 20]\n[40, 50, 60]\n20",
      },
      {
        prompt: "What does this code print?",
        code: [
          'stock = {"pear": 3, "fig": 0, "plum": 5}',
          "total = 0",
          "for name, count in stock.items():",
          "    if count == 0:",
          "        continue",
          "    total += count",
          "    print(name, total)",
          "print(len(stock), total)",
        ],
        output: "pear 3\nplum 8\n3 8",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def make_counter(step):",
          "    n = 0",
          "    def tick():",
          "        nonlocal n",
          "        n += step",
          "        return n",
          "    return tick",
          "",
          "a = make_counter(2)",
          "b = make_counter(5)",
          "print(a(), a(), b(), a())",
        ],
        output: "2 4 5 6",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def f(n):",
          "    if n <= 1:",
          "        return n",
          "    return f(n - 1) + f(n - 2)",
          "",
          "def g(n):",
          "    if n == 0:",
          "        return []",
          "    return g(n - 1) + [f(n)]",
          "",
          "print(g(6))",
        ],
        output: "[1, 1, 2, 3, 5, 8]",
      },
      {
        prompt: "What does this code print?",
        code: [
          's = "  Data,Science,2026  "',
          'parts = s.strip().split(",")',
          "print(parts)",
          'print(parts[1].lower().replace("c", "k"))',
          'print("-".join(p[:2] for p in parts))',
          'print(s.count(" "))',
        ],
        output: "['Data', 'Science', '2026']\nskienke\nDa-Sc-20\n4",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def add(item, bag=[]):",
          "    bag.append(item)",
          "    return bag",
          "",
          "x = add(1)",
          "y = add(2)",
          "z = add(3, [])",
          "print(x)",
          "print(y is x)",
          "print(z)",
        ],
        output: "[1, 2]\nTrue\n[3]",
      },
    ],
    choice: [
      { stem: "What is the value of 7 // 2 + 7 % 2 in Python 3?", options: ["3", "4", "4.5", "5"], answer: "B" },
      {
        stem: "Which expression builds the list of the squares of 0 through 4?",
        options: ["[x * x for x in range(4)]", "[x ** 2 for x in range(5)]", "{x ** 2 for x in range(5)}", "(x ** 2 for x in range(5))"],
        answer: "B",
      },
      { stem: "Which of these types is immutable?", options: ["list", "dict", "tuple", "set"], answer: "C" },
      { stem: "What does the expression 'abc' * 2 + 'd' evaluate to?", options: ["'abcabcd'", "'abcdd'", "'abcd2'", "an error"], answer: "A" },
      {
        stem: "After d = {}, which statement adds the key 'k' with the value 1?",
        options: ["d.add('k', 1)", "d['k'] = 1", "d.append(('k', 1))", "d = d + {'k': 1}"],
        answer: "B",
      },
      { stem: "What does len(set([1, 2, 2, 3, 3, 3])) return?", options: ["6", "3", "2", "1"], answer: "B" },
    ],
    bugs: [
      {
        prompt: "This function should return the average of a list of numbers, but the last line fails. Explain the bug and how to fix it.",
        code: [
          "def average(values):",
          "    total = 0",
          "    for v in values:",
          "        total += v",
          "    return total / len(values)",
          "",
          "print(average([]))",
        ],
        result: "ZeroDivisionError: division by zero",
      },
      {
        prompt: "This function should return the list without its negative numbers, but it prints the wrong list. Explain the bug.",
        code: [
          "def remove_negatives(items):",
          "    for x in items:",
          "        if x < 0:",
          "            items.remove(x)",
          "    return items",
          "",
          "print(remove_negatives([3, -1, -2, 5]))",
        ],
        result: "[3, -2, 5]",
      },
    ],
  },
  {
    file: "exam-2-comprehensions-and-scope.pdf",
    title: "Midterm Examination",
    term: "Spring term",
    code: [
      {
        prompt: "What does this code print?",
        code: [
          'words = ["tea", "coffee", "milk", "juice"]',
          "lengths = {w: len(w) for w in words}",
          "long_words = [w for w in words if lengths[w] > 4]",
          "print(long_words)",
          "print(sorted(lengths.values(), reverse=True))",
          "print(max(lengths, key=lengths.get))",
        ],
        output: "['coffee', 'juice']\n[6, 5, 4, 3]\ncoffee",
      },
      {
        prompt: "What does this code print?",
        code: [
          "x = 10",
          "squares = [x * x for x in range(4)]",
          "print(squares)",
          "print(x)",
          "total = sum(x for x in range(1, 4))",
          "print(total, x)",
        ],
        output: "[0, 1, 4, 9]\n10\n6 10",
      },
      {
        prompt: "What does this code print?",
        code: [
          "funcs = []",
          "for i in range(3):",
          "    funcs.append(lambda: i * 10)",
          "",
          "print([f() for f in funcs])",
          "",
          "funcs = [lambda i=i: i * 10 for i in range(3)]",
          "print([f() for f in funcs])",
        ],
        output: "[20, 20, 20]\n[0, 10, 20]",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def depth(items):",
          "    biggest = 0",
          "    for item in items:",
          "        if isinstance(item, list):",
          "            biggest = max(biggest, depth(item))",
          "    return biggest + 1",
          "",
          "print(depth([]))",
          "print(depth([1, [2, [3]], [4]]))",
        ],
        output: "1\n3",
      },
      {
        prompt: "What does this code print?",
        code: [
          'line = "name=Ada;age=36;city=Oslo"',
          'pairs = [p.split("=") for p in line.split(";")]',
          "record = dict(pairs)",
          'print(record["age"] + "1")',
          'print(int(record["age"]) + 1)',
          'print(record.get("zip", "none"))',
          "print(sorted(record)[0])",
        ],
        output: "361\n37\nnone\nage",
      },
      {
        prompt: "What does this code print?",
        code: [
          "a = [1, 2, 3]",
          "b = a",
          "c = a[:]",
          "b.append(4)",
          "c.append(5)",
          "print(a)",
          "print(c)",
          "print(a is b, a == c)",
        ],
        output: "[1, 2, 3, 4]\n[1, 2, 3, 5]\nTrue False",
      },
    ],
    choice: [
      { stem: "What does bool([]) return?", options: ["True", "False", "None", "It raises an error"], answer: "B" },
      { stem: "Which keyword begins the block that handles an exception?", options: ["catch", "except", "rescue", "handle"], answer: "B" },
      {
        stem: "What is the value of \"a,b,,c\".split(\",\")?",
        options: ["['a', 'b', 'c']", "['a', 'b', '', 'c']", "['a', 'b', ' ', 'c']", "('a', 'b', 'c')"],
        answer: "B",
      },
      { stem: "Which numbers does range(2, 10, 3) produce?", options: ["2, 5, 8", "2, 5, 8, 10", "2, 6, 10", "3, 6, 9"], answer: "A" },
      {
        stem: "Which expression returns the last element of a non-empty list called items?",
        options: ["items[len(items)]", "items[-1]", "items.last()", "items[-0]"],
        answer: "B",
      },
      {
        stem: "What does print(type(3 / 2)) display?",
        options: ["<class 'int'>", "<class 'float'>", "<class 'double'>", "<class 'number'>"],
        answer: "B",
      },
    ],
    bugs: [
      {
        prompt: "This function should return the last word of a sentence, but the last line fails. Explain the bug and the fix.",
        code: [
          "def last_word(text):",
          "    words = text.split()",
          "    return words[len(words)]",
          "",
          'print(last_word("big red apple"))',
        ],
        result: "IndexError: list index out of range",
      },
      {
        prompt: "This program should print 5, but it fails. Explain why, and give one way to fix it.",
        code: [
          "total = 0",
          "",
          "def add(n):",
          "    total = total + n",
          "",
          "add(5)",
          "print(total)",
        ],
        result: "UnboundLocalError: cannot access local variable 'total' where it is not associated with a value",
      },
    ],
  },
  {
    file: "exam-3-flow-and-sorting.pdf",
    title: "Final Examination",
    term: "Fall term",
    code: [
      {
        prompt: "What does this code print?",
        code: [
          'data = [("b", 2), ("a", 2), ("c", 1)]',
          "by_count = sorted(data, key=lambda p: p[1])",
          "print(by_count)",
          "by_both = sorted(data, key=lambda p: (-p[1], p[0]))",
          "print(by_both)",
          "print(data[0])",
        ],
        output: "[('c', 1), ('b', 2), ('a', 2)]\n[('a', 2), ('b', 2), ('c', 1)]\n('b', 2)",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def run(x):",
          "    try:",
          '        print("start")',
          "        return 10 // x",
          "    except ZeroDivisionError:",
          "        return -1",
          "    finally:",
          '        print("done")',
          "",
          "print(run(5))",
          "print(run(0))",
        ],
        output: "start\ndone\n2\nstart\ndone\n-1",
      },
      {
        prompt: "What does this code print?",
        code: [
          "def evens(limit):",
          "    n = 0",
          "    while n < limit:",
          "        yield n",
          "        n += 2",
          "",
          "gen = evens(7)",
          "print(next(gen), next(gen))",
          "print(list(gen))",
          "print(list(gen))",
        ],
        output: "0 2\n[4, 6]\n[]",
      },
      {
        prompt: "What does this code print?",
        code: [
          'word = "mississippi"',
          "print(word[2:6])",
          "print(word[::-1][:3])",
          'print(word.find("ss"), word.rfind("ss"))',
          'print(word.count("ss"))',
          "print(word.title().swapcase())",
        ],
        output: "ssis\nipp\n2 5\n2\nmISSISSIPPI",
      },
      {
        prompt: "What does this code print?",
        code: [
          "a = {1, 2, 3, 4}",
          "b = {3, 4, 5}",
          "print(sorted(a & b), sorted(a - b))",
          "print(len(a | b))",
          "n = 0",
          "while n < 3:",
          "    n += 1",
          "else:",
          '    print("else", n)',
        ],
        output: "[3, 4] [1, 2]\n5\nelse 3",
      },
      {
        prompt: "What does this code print?",
        code: [
          "counts = {}",
          'for ch in "banana":',
          "    counts[ch] = counts.get(ch, 0) + 1",
          "print(counts)",
          "copy = counts",
          'copy["z"] = 0',
          "print(len(counts))",
          "print(list(counts)[0])",
        ],
        output: "{'b': 1, 'a': 3, 'n': 2}\n4\nb",
      },
    ],
    choice: [
      { stem: "What does list(range(3)) return?", options: ["[1, 2, 3]", "[0, 1, 2]", "[0, 1, 2, 3]", "(0, 1, 2)"], answer: "B" },
      {
        stem: "Which of these lines raises an error?",
        options: ["t = (1, 2); t[0]", "t = (1, 2); t[0] = 5", "t = (1, 2); len(t)", "t = (1, 2); t + (3,)"],
        answer: "B",
      },
      { stem: "What is the value of 2 ** 3 ** 2?", options: ["64", "512", "36", "128"], answer: "B" },
      { stem: "What does 'Python'[1:4] evaluate to?", options: ["'Pyt'", "'yth'", "'ytho'", "'thon'"], answer: "B" },
      { stem: "What does '-'.join(['a', 'b', 'c']) return?", options: ["'a-b-c'", "'-abc'", "['a-b-c']", "'abc-'"], answer: "A" },
      { stem: "What is the value of not (True and False) or False?", options: ["True", "False", "None", "An error"], answer: "A" },
    ],
    bugs: [
      {
        prompt: "This function should count the lowercase vowels in a string, but it always returns 0. Explain the bug and the fix.",
        code: [
          "def count_vowels(text):",
          "    count = 0",
          "    for ch in text:",
          '        if ch in "aeiou":',
          "            count + 1",
          "    return count",
          "",
          'print(count_vowels("banana"))',
        ],
        result: "0",
      },
      {
        prompt: "This function should return the two smallest numbers, but the last line fails. Explain the bug and the fix.",
        code: [
          "def first_two(items):",
          "    items = items.sort()",
          "    return items[:2]",
          "",
          "print(first_two([4, 1, 3]))",
        ],
        result: "TypeError: 'NoneType' object is not subscriptable",
      },
    ],
  },
];

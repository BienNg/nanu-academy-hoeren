import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { staleIndexFiles } from "./lib/clip-index.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const ausbildungDataDir = join(repoRoot, "src/data/ausbildung");
const ausbildungAudioRoot = join(repoRoot, "public/audio/ausbildung");
const levelsDataDir = join(repoRoot, "src/data/levels");
const levelsAudioRoot = join(repoRoot, "public/audio");
const livingDataDir = join(repoRoot, "src/data/living");
const livingAudioRoot = join(repoRoot, "public/audio/living");
const livingImageRoot = join(repoRoot, "public/images/living");
const grammarDataDir = join(repoRoot, "src/data/grammar");
const grammarAudioRoot = join(repoRoot, "public/audio/grammar");
const worldAudioRoot = join(repoRoot, "public/audio/grammar-world");
const chaptersPath = join(repoRoot, "src/data/chapters.json");
const publicDir = join(repoRoot, "public");
const mediaListPath = join(repoRoot, "src/data/media-files.json");

const errors = [];
const skippedMissingAudio = [];
const skippedMissingImages = [];

function rel(absolutePath) {
  return absolutePath.replace(`${repoRoot}/`, "");
}

/**
 * macOS APFS returns NFD names from readdir while JSON and git store NFC
 * (`ü` vs `u` + combining diaeresis). Compare both sides in NFC so a real
 * matching file is not reported as an orphan.
 */
function nfc(name) {
  return name.normalize("NFC");
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listJsonFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
}

function listDirs(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .sort();
}

/**
 * Pair a clips JSON file with its audio folder.
 * Clips listed in JSON without an MP3 are skipped (not an error).
 * Reports orphaned MP3s on disk that have no JSON entry.
 */
function checkContentFile(jsonPath, audioDir) {
  const jsonRel = rel(jsonPath);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`Could not parse ${jsonRel}: ${message}`);
    return;
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.clips)) {
    errors.push(`${jsonRel} must be an object with a "clips" array`);
    return;
  }

  const listedFilenames = new Set();

  parsed.clips.forEach((clip, index) => {
    if (
      !isRecord(clip) ||
      typeof clip.filename !== "string" ||
      clip.filename.length === 0
    ) {
      errors.push(
        `${jsonRel} clips[${index}] is missing a non-empty "filename" string`,
      );
      return;
    }

    if (typeof clip.script !== "string" || clip.script.length === 0) {
      errors.push(
        `${jsonRel} clips[${index}] is missing a non-empty "script" string`,
      );
    }

    if (
      clip.noSentenceOrder !== undefined &&
      typeof clip.noSentenceOrder !== "boolean"
    ) {
      errors.push(
        `${jsonRel} clips[${index}] "noSentenceOrder" must be true or false`,
      );
    }

    checkClipGaps(clip, `${jsonRel} clips[${index}]`);
    checkClipConjugation(clip, `${jsonRel} clips[${index}]`, audioDir, listedFilenames);

    listedFilenames.add(nfc(clip.filename));
    const audioPath = join(audioDir, clip.filename);
    if (!existsSync(audioPath)) {
      skippedMissingAudio.push(
        `${rel(audioPath)} (listed in ${jsonRel})`,
      );
    }
  });

  if (parsed.videos !== undefined) {
    if (!Array.isArray(parsed.videos)) {
      errors.push(`${jsonRel} "videos" must be an array when present`);
    } else {
      parsed.videos.forEach((video, index) => {
        if (
          !isRecord(video) ||
          typeof video.title !== "string" ||
          video.title.trim().length === 0
        ) {
          errors.push(
            `${jsonRel} videos[${index}] is missing a non-empty "title" string`,
          );
        }
        if (
          !isRecord(video) ||
          typeof video.url !== "string" ||
          video.url.trim().length === 0
        ) {
          errors.push(
            `${jsonRel} videos[${index}] is missing a non-empty "url" string`,
          );
        }
        if (
          isRecord(video) &&
          video.titleVi !== undefined &&
          (typeof video.titleVi !== "string" || video.titleVi.trim().length === 0)
        ) {
          errors.push(
            `${jsonRel} videos[${index}] "titleVi" must be a non-empty string when present`,
          );
        }
      });
    }
  }

  if (parsed.grammar !== undefined) {
    checkLessonGrammar(parsed.grammar, jsonRel, audioDir, listedFilenames);
  }

  if (!existsSync(audioDir)) {
    return;
  }

  const mp3Files = readdirSync(audioDir).filter((name) => name.endsWith(".mp3"));
  for (const mp3Name of mp3Files) {
    if (!listedFilenames.has(nfc(mp3Name))) {
      errors.push(
        `Orphaned audio file: ${rel(join(audioDir, mp3Name))} (no matching entry in ${jsonRel})`,
      );
    }
  }
}

function checkAusbildung() {
  if (!existsSync(ausbildungDataDir)) {
    errors.push(`Missing content directory: ${rel(ausbildungDataDir)}`);
    return 0;
  }

  const jsonFiles = listJsonFiles(ausbildungDataDir);
  if (jsonFiles.length === 0) {
    errors.push(`No JSON files found in ${rel(ausbildungDataDir)}`);
    return 0;
  }

  for (const jsonName of jsonFiles) {
    const folder = jsonName.slice(0, -".json".length);
    checkContentFile(
      join(ausbildungDataDir, jsonName),
      join(ausbildungAudioRoot, folder),
    );
  }

  return jsonFiles.length;
}

/** Words of a script as grammar-gaps.ts sees them: edge punctuation off, lowercased. */
function scriptWords(script) {
  return script
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^[.,?!:;"'„“”‚‘’«»…()]+|[.,?!:;"'„“”‚‘’«»…()]+$/g, "").toLowerCase())
    .filter(Boolean);
}

/** Topic ids from src/data/grammar/topics.json, filled by checkGrammar. */
const grammarTopicIds = new Set();

/**
 * src/data/grammar: every topic needs an id, a label, a "from" Lektion that
 * exists in chapters.json, and sets of 2+ forms or "verbs": true. The verb
 * table maps each infinitive to person → form strings.
 */
function checkGrammar() {
  const topicsPath = join(grammarDataDir, "topics.json");
  const verbsPath = join(grammarDataDir, "verbs.json");
  let lessonKeys = new Set();
  try {
    const chapters = JSON.parse(readFileSync(chaptersPath, "utf8"));
    lessonKeys = new Set(
      chapters.flatMap((level) => (level.chapters ?? []).map((chapter) => `${level.slug}/${chapter.slug}`)),
    );
  } catch {
    errors.push(`Could not read ${rel(chaptersPath)} to check grammar topics`);
  }

  let topicsFile;
  try {
    topicsFile = JSON.parse(readFileSync(topicsPath, "utf8"));
  } catch (error) {
    errors.push(`Could not parse ${rel(topicsPath)}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isRecord(topicsFile) || !Array.isArray(topicsFile.topics)) {
    errors.push(`${rel(topicsPath)} must be an object with a "topics" array`);
    return;
  }
  topicsFile.topics.forEach((topic, index) => {
    const where = `${rel(topicsPath)} topics[${index}]`;
    if (!isRecord(topic) || typeof topic.id !== "string" || !SLUG.test(topic.id)) {
      errors.push(`${where} needs a lowercase "id" like "possessiv"`);
      return;
    }
    if (grammarTopicIds.has(topic.id)) errors.push(`${where} repeats topic id "${topic.id}"`);
    grammarTopicIds.add(topic.id);
    if (typeof topic.labelVi !== "string" || topic.labelVi.trim() === "") {
      errors.push(`${where} is missing a non-empty "labelVi"`);
    }
    if (typeof topic.from !== "string" || !lessonKeys.has(topic.from)) {
      errors.push(`${where} "from" must be a Lektion from chapters.json, like "a1-1/lektion-5"`);
    }
    for (const flag of ["auto", "onlyBeforeNoun", "verbs"]) {
      if (topic[flag] !== undefined && typeof topic[flag] !== "boolean") {
        errors.push(`${where} "${flag}" must be true or false`);
      }
    }
    if (topic.ruleVi !== undefined && typeof topic.ruleVi !== "string") {
      errors.push(`${where} "ruleVi" must be a string`);
    }
    if (topic.sets !== undefined) {
      const valid =
        Array.isArray(topic.sets) &&
        topic.sets.every(
          (set) =>
            Array.isArray(set) &&
            set.length >= 2 &&
            set.every((form) => typeof form === "string" && form.trim() !== "" && !/\s/.test(form.trim())),
        );
      if (!valid) errors.push(`${where} "sets" must be a list of sets, each with 2+ single words`);
    }
    if (topic.sets === undefined && topic.verbs !== true) {
      errors.push(`${where} needs "sets" or "verbs": true`);
    }
  });

  let verbs;
  try {
    verbs = JSON.parse(readFileSync(verbsPath, "utf8"));
  } catch (error) {
    errors.push(`Could not parse ${rel(verbsPath)}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isRecord(verbs)) {
    errors.push(`${rel(verbsPath)} must be an object of infinitive → { person: form }`);
    return;
  }
  for (const [infinitive, forms] of Object.entries(verbs)) {
    const valid =
      isRecord(forms) &&
      Object.values(forms).length >= 2 &&
      Object.values(forms).every((form) => typeof form === "string" && form.trim() !== "" && !/\s/.test(form.trim()));
    if (!valid) errors.push(`${rel(verbsPath)} "${infinitive}" must map persons to single-word forms`);
  }
}

const GRAMMAR_TENSES = ["praesens", "perfekt", "praeteritum"];
const STORED_TENSES = ["praesens", "praeteritum"];

/** src/data/grammar/tenses.json, filled by checkTenses. Null when it is missing or broken. */
let tenseTables = null;
/** Verbs some Lektion teaches, so their table audio is not orphaned. */
const taughtVerbs = new Set();

/**
 * tenses.json: persons with id/label/say, the three tenses, and per verb a
 * Präsens and Präteritum form for every person, a one-word Partizip, a
 * Vietnamese gloss, and an aux that is itself in the table.
 */
function checkTenses() {
  const tensesPath = join(grammarDataDir, "tenses.json");
  const where = rel(tensesPath);
  if (!existsSync(tensesPath)) return;
  let file;
  try {
    file = JSON.parse(readFileSync(tensesPath, "utf8"));
  } catch (error) {
    errors.push(`Could not parse ${where}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isRecord(file) || !Array.isArray(file.persons) || !Array.isArray(file.tenses) || !isRecord(file.verbs)) {
    errors.push(`${where} must have "persons", "tenses" and "verbs"`);
    return;
  }
  const personIds = [];
  file.persons.forEach((person, index) => {
    if (!isRecord(person) || typeof person.id !== "string" || !SLUG.test(person.id)) {
      errors.push(`${where} persons[${index}] needs a lowercase "id"`);
      return;
    }
    for (const key of ["label", "say"]) {
      if (typeof person[key] !== "string" || person[key].trim() === "") {
        errors.push(`${where} persons[${index}] is missing a non-empty "${key}"`);
      }
    }
    personIds.push(person.id);
  });
  const tenseIds = file.tenses.map((tense) => (isRecord(tense) ? tense.id : null));
  for (const id of GRAMMAR_TENSES) {
    if (!tenseIds.includes(id)) errors.push(`${where} "tenses" is missing "${id}"`);
  }
  for (const [infinitive, verb] of Object.entries(file.verbs)) {
    const verbWhere = `${where} verbs.${infinitive}`;
    if (!isRecord(verb)) {
      errors.push(`${verbWhere} must be an object`);
      continue;
    }
    for (const tense of STORED_TENSES) {
      for (const personId of personIds) {
        const form = isRecord(verb[tense]) ? verb[tense][personId] : undefined;
        if (typeof form !== "string" || form.trim() === "" || /\s/.test(form.trim())) {
          errors.push(`${verbWhere}.${tense} needs a one-word form for "${personId}"`);
        }
      }
    }
    if (typeof verb.partizip !== "string" || verb.partizip.trim() === "" || /\s/.test(verb.partizip.trim())) {
      errors.push(`${verbWhere} needs a one-word "partizip"`);
    }
    if (typeof verb.vi !== "string" || verb.vi.trim() === "") {
      errors.push(`${verbWhere} needs a Vietnamese gloss in "vi"`);
    }
    if (typeof verb.aux !== "string" || !isRecord(file.verbs[verb.aux])) {
      errors.push(`${verbWhere} "aux" must be a verb in ${where}, like "haben"`);
    }
  }
  tenseTables = { personIds, verbs: file.verbs };
}

/**
 * A Lektion's "grammar" block: topics with known verbs, tips, examples with
 * audio next to the Lektion's clips, and transform/error drills.
 */
function checkLessonGrammar(grammar, jsonRel, audioDir, listedFilenames) {
  if (!Array.isArray(grammar)) {
    errors.push(`${jsonRel} "grammar" must be a list of topics`);
    return;
  }
  const topicIds = new Set();
  grammar.forEach((topic, topicIndex) => {
    const where = `${jsonRel} grammar[${topicIndex}]`;
    if (!isRecord(topic) || typeof topic.id !== "string" || !SLUG.test(topic.id)) {
      errors.push(`${where} needs a lowercase "id" like "vergangenheit-haben-sein"`);
      return;
    }
    if (topicIds.has(topic.id)) errors.push(`${where} repeats topic id "${topic.id}"`);
    topicIds.add(topic.id);
    if (typeof topic.titleVi !== "string" || topic.titleVi.trim() === "") {
      errors.push(`${where} is missing a non-empty "titleVi"`);
    }
    const verbs = Array.isArray(topic.verbs) ? topic.verbs : [];
    const scriptedPractice = Array.isArray(topic.practice) && topic.practice.length > 0;
    if (verbs.length === 0 && !scriptedPractice) {
      errors.push(`${where} "verbs" must list at least one verb`);
    }
    for (const verb of verbs) {
      if (!tenseTables || !isRecord(tenseTables.verbs[verb])) {
        errors.push(`${where} verb "${verb}" is not in src/data/grammar/tenses.json`);
      } else {
        taughtVerbs.add(verb);
      }
    }
    const inTopic = (verb, itemWhere) => {
      if (verb !== undefined && !verbs.includes(verb)) {
        errors.push(`${itemWhere} "verb" "${verb}" is not in the topic's "verbs"`);
      }
    };
    const tense = (value, itemWhere) => {
      if (!GRAMMAR_TENSES.includes(value)) {
        errors.push(`${itemWhere} "tense" must be one of ${GRAMMAR_TENSES.join(", ")}`);
      }
    };

    const tipIds = new Set();
    (Array.isArray(topic.tips) ? topic.tips : []).forEach((tip, index) => {
      const tipWhere = `${where} tips[${index}]`;
      if (!isRecord(tip) || typeof tip.id !== "string" || !SLUG.test(tip.id)) {
        errors.push(`${tipWhere} needs a lowercase "id"`);
        return;
      }
      if (tipIds.has(tip.id)) errors.push(`${tipWhere} repeats tip id "${tip.id}"`);
      tipIds.add(tip.id);
      for (const key of ["titleVi", "textVi"]) {
        if (typeof tip[key] !== "string" || tip[key].trim() === "") {
          errors.push(`${tipWhere} is missing a non-empty "${key}"`);
        }
      }
      inTopic(tip.verb, tipWhere);
      if (tip.tense !== undefined) tense(tip.tense, tipWhere);
    });

    (Array.isArray(topic.examples) ? topic.examples : []).forEach((example, index) => {
      const exampleWhere = `${where} examples[${index}]`;
      if (!isRecord(example) || typeof example.filename !== "string" || example.filename.length === 0) {
        errors.push(`${exampleWhere} is missing a non-empty "filename" string`);
        return;
      }
      for (const key of ["script", "translationVi"]) {
        if (typeof example[key] !== "string" || example[key].trim() === "") {
          errors.push(`${exampleWhere} is missing a non-empty "${key}"`);
        }
      }
      inTopic(example.verb, exampleWhere);
      tense(example.tense, exampleWhere);
      if (tenseTables && !tenseTables.personIds.includes(example.person)) {
        errors.push(`${exampleWhere} "person" must be one of ${tenseTables.personIds.join(", ")}`);
      }
      if (listedFilenames.has(nfc(example.filename))) {
        errors.push(`${exampleWhere} repeats filename "${example.filename}"`);
      }
      listedFilenames.add(nfc(example.filename));
      if (!existsSync(join(audioDir, example.filename))) {
        skippedMissingAudio.push(`${rel(join(audioDir, example.filename))} (listed in ${exampleWhere})`);
      }
    });

    (Array.isArray(topic.drills) ? topic.drills : []).forEach((drill, index) => {
      const drillWhere = `${where} drills[${index}]`;
      if (!isRecord(drill)) {
        errors.push(`${drillWhere} must be an object`);
        return;
      }
      inTopic(drill.verb, drillWhere);
      const text = (key) => typeof drill[key] === "string" && drill[key].trim() !== "";
      if (drill.type === "transform") {
        tense(drill.tense, drillWhere);
        for (const key of ["from", "to", "translationVi"]) {
          if (!text(key)) errors.push(`${drillWhere} is missing a non-empty "${key}"`);
        }
        if (text("from") && text("to") && drill.from.trim() === drill.to.trim()) {
          errors.push(`${drillWhere} "from" and "to" are the same sentence`);
        }
      } else if (drill.type === "error") {
        if (!text("script")) errors.push(`${drillWhere} is missing a non-empty "script"`);
        if (drill.fix !== undefined) {
          if (!text("fix")) errors.push(`${drillWhere} "fix" must be a non-empty sentence`);
          else if (text("script") && drill.fix.trim() === drill.script.trim()) {
            errors.push(`${drillWhere} "fix" equals "script"; leave "fix" out for a correct sentence`);
          }
          if (!text("whyVi")) errors.push(`${drillWhere} needs a "whyVi" when it has a "fix"`);
        }
      } else {
        errors.push(`${drillWhere} "type" must be "transform" or "error"`);
      }
    });

    checkLessonStudy(topic.study, where, verbs, audioDir, listedFilenames);
    if (topic.practice !== undefined) {
      checkLessonStudy(topic.practice, `${where} practice`, verbs, audioDir, listedFilenames);
    }
  });
}

/**
 * A topic's "study": parts of screens as on the class slides. Tables name a
 * topic verb, tasks have one right answer, every word order of a translate
 * uses the same chips, and every MP3 is listed once.
 */
function checkLessonStudy(study, topicWhere, verbs, audioDir, listedFilenames) {
  if (!Array.isArray(study) || study.length === 0) {
    errors.push(`${topicWhere} "study" must list at least one part`);
    return;
  }
  const text = (value) => typeof value === "string" && value.trim() !== "";
  const audio = (filename, itemWhere) => {
    if (!text(filename)) {
      errors.push(`${itemWhere} is missing a non-empty "filename"`);
      return;
    }
    if (listedFilenames.has(nfc(filename))) errors.push(`${itemWhere} repeats filename "${filename}"`);
    listedFilenames.add(nfc(filename));
    if (!existsSync(join(audioDir, filename))) {
      skippedMissingAudio.push(`${rel(join(audioDir, filename))} (listed in ${itemWhere})`);
    }
  };
  const PREP_TONES = ["vor", "seit", "in", "in-spaeter", "fuer"];
  /** A Vietnamese line colored by a tense or a preposition, and its marker word in it. */
  const cue = (item, itemWhere) => {
    if (!text(item.vi)) errors.push(`${itemWhere} is missing a non-empty "vi"`);
    const hasTense = GRAMMAR_TENSES.includes(item.tense);
    const hasTone = PREP_TONES.includes(item.tone);
    if (item.tense !== undefined && !hasTense) {
      errors.push(`${itemWhere} "tense" must be one of ${GRAMMAR_TENSES.join(", ")}`);
    }
    if (item.tone !== undefined && !hasTone) {
      errors.push(`${itemWhere} "tone" must be one of ${PREP_TONES.join(", ")}`);
    }
    if (!hasTense && !hasTone) {
      errors.push(`${itemWhere} needs a "tense" or a "tone"`);
    }
    if (item.markerVi !== undefined && !(text(item.markerVi) && text(item.vi) && item.vi.includes(item.markerVi))) {
      errors.push(`${itemWhere} "markerVi" must be a word of "vi"`);
    }
  };
  const prepTone = (value, itemWhere) => {
    if (!PREP_TONES.includes(value)) errors.push(`${itemWhere} "tone" must be one of ${PREP_TONES.join(", ")}`);
  };
  const sortedWords = (script) => scriptWords(script).sort().join(" ");

  const partKeys = new Set();
  study.forEach((part, partIndex) => {
    const partWhere = `${topicWhere} study[${partIndex}]`;
    if (!isRecord(part) || !text(part.key)) {
      errors.push(`${partWhere} needs a non-empty "key"`);
      return;
    }
    if (partKeys.has(part.key)) errors.push(`${partWhere} repeats key "${part.key}"`);
    partKeys.add(part.key);
    if (!text(part.titleVi)) errors.push(`${partWhere} is missing a non-empty "titleVi"`);
    if (!Array.isArray(part.screens) || part.screens.length === 0) {
      errors.push(`${partWhere} "screens" must list at least one screen`);
      return;
    }
    part.screens.forEach((screen, screenIndex) => {
      const screenWhere = `${partWhere} screens[${screenIndex}]`;
      if (!isRecord(screen)) {
        errors.push(`${screenWhere} must be an object`);
        return;
      }
      switch (screen.kind) {
        case "overview":
          break;
        case "known":
          if (!Array.isArray(screen.rows) || screen.rows.length === 0) {
            errors.push(`${screenWhere} "rows" must list at least one verb`);
            break;
          }
          screen.rows.forEach((row, rowIndex) => {
            const rowWhere = `${screenWhere} rows[${rowIndex}]`;
            if (!isRecord(row) || !text(row.praesens) || !text(row.perfekt) || typeof row.today !== "boolean") {
              errors.push(`${rowWhere} needs "praesens", "perfekt" and a true/false "today"`);
            }
          });
          break;
        case "table":
          if (!verbs.includes(screen.verb)) errors.push(`${screenWhere} "verb" "${screen.verb}" is not in the topic's "verbs"`);
          break;
        case "beispiele":
          if (screen.reveal !== "all" && screen.reveal !== "step") {
            errors.push(`${screenWhere} "reveal" must be "all" or "step"`);
          }
          if (!Array.isArray(screen.rows) || screen.rows.length === 0) {
            errors.push(`${screenWhere} "rows" must list at least one sentence`);
            break;
          }
          screen.rows.forEach((row, rowIndex) => {
            const rowWhere = `${screenWhere} rows[${rowIndex}]`;
            if (!isRecord(row)) {
              errors.push(`${rowWhere} must be an object`);
              return;
            }
            cue(row, rowWhere);
            if (!text(row.de)) errors.push(`${rowWhere} is missing a non-empty "de"`);
            const words = new Set(text(row.de) ? scriptWords(row.de) : []);
            if (!Array.isArray(row.verbWords) || row.verbWords.length === 0) {
              errors.push(`${rowWhere} "verbWords" must list the verb's words`);
            } else {
              for (const word of row.verbWords) {
                if (!words.has(String(word).toLowerCase())) errors.push(`${rowWhere} verb word "${word}" is not in "de"`);
              }
            }
            audio(row.filename, rowWhere);
          });
          break;
        case "choice": {
          cue(screen, screenWhere);
          const options = Array.isArray(screen.options) ? screen.options : [];
          if (options.length < 2 || !options.every(text)) errors.push(`${screenWhere} "options" must list 2 or more texts`);
          if (new Set(options).size !== options.length) errors.push(`${screenWhere} "options" repeat`);
          if (!options.includes(screen.answer)) errors.push(`${screenWhere} "answer" must be one of the "options"`);
          if (screen.prompt !== undefined && !(text(screen.prompt) && screen.prompt.includes("____"))) {
            errors.push(`${screenWhere} "prompt" must hold the blank ____`);
          }
          for (const key of ["script", "whyVi"]) {
            if (!text(screen[key])) errors.push(`${screenWhere} is missing a non-empty "${key}"`);
          }
          audio(screen.filename, screenWhere);
          break;
        }
        case "translate": {
          cue(screen, screenWhere);
          const answers = Array.isArray(screen.answers) ? screen.answers : [];
          if (answers.length === 0 || !answers.every(text)) {
            errors.push(`${screenWhere} "answers" must list at least one sentence`);
            break;
          }
          const chips = sortedWords(answers[0]);
          for (const answer of answers.slice(1)) {
            if (sortedWords(answer) !== chips) errors.push(`${screenWhere} answer "${answer}" uses other words than the first`);
          }
          const inAnswer = new Set(scriptWords(answers[0]));
          for (const word of screen.distractors ?? []) {
            if (inAnswer.has(String(word).toLowerCase())) errors.push(`${screenWhere} distractor "${word}" is in the answer`);
          }
          for (const hint of screen.hints ?? []) {
            if (!isRecord(hint) || !text(hint.de) || !text(hint.vi)) errors.push(`${screenWhere} hints need "de" and "vi"`);
          }
          if (!text(screen.whyVi)) errors.push(`${screenWhere} is missing a non-empty "whyVi"`);
          audio(screen.filename, screenWhere);
          const more = screen.moreFilenames ?? [];
          if (!Array.isArray(more) || more.length > answers.length - 1) {
            errors.push(`${screenWhere} "moreFilenames" can name one file per answer after the first`);
          } else {
            more.forEach((filename, index) => audio(filename, `${screenWhere} moreFilenames[${index}]`));
          }
          break;
        }
        case "hook":
          if (!text(screen.title)) errors.push(`${screenWhere} is missing a non-empty "title"`);
          if (!Array.isArray(screen.lines) || screen.lines.length === 0) {
            errors.push(`${screenWhere} "lines" must list at least one line`);
            break;
          }
          screen.lines.forEach((line, lineIndex) => {
            const lineWhere = `${screenWhere} lines[${lineIndex}]`;
            if (!isRecord(line) || !text(line.text)) {
              errors.push(`${lineWhere} needs a non-empty "text"`);
              return;
            }
            if (line.tone !== undefined) prepTone(line.tone, lineWhere);
            if (line.mark !== undefined && !(text(line.mark) && line.text.toLowerCase().includes(String(line.mark).toLowerCase()))) {
              errors.push(`${lineWhere} "mark" must be part of "text"`);
            }
          });
          break;
        case "timeline":
          if (!text(screen.title)) errors.push(`${screenWhere} is missing a non-empty "title"`);
          if (!Array.isArray(screen.marks) || screen.marks.length === 0) {
            errors.push(`${screenWhere} "marks" must list at least one preposition`);
            break;
          }
          screen.marks.forEach((mark, markIndex) => {
            const markWhere = `${screenWhere} marks[${markIndex}]`;
            if (!isRecord(mark) || !text(mark.label) || !text(mark.note)) {
              errors.push(`${markWhere} needs a "label" and a "note"`);
              return;
            }
            prepTone(mark.id, markWhere);
          });
          break;
        case "gloss": {
          prepTone(screen.tone, screenWhere);
          if (!text(screen.label)) errors.push(`${screenWhere} is missing a non-empty "label"`);
          if (!Array.isArray(screen.pairs) || screen.pairs.length === 0) {
            errors.push(`${screenWhere} "pairs" must list at least one phrase`);
          } else {
            screen.pairs.forEach((pair, pairIndex) => {
              const pairWhere = `${screenWhere} pairs[${pairIndex}]`;
              if (!isRecord(pair) || !text(pair.de) || !text(pair.vi)) {
                errors.push(`${pairWhere} needs "de" and "vi"`);
              }
            });
          }
          if (screen.sentence !== undefined) {
            const sentence = screen.sentence;
            if (!isRecord(sentence) || !text(sentence.vi) || !text(sentence.de) || !text(sentence.mark)) {
              errors.push(`${screenWhere} "sentence" needs "vi", "de" and "mark"`);
            } else if (!sentence.de.toLowerCase().includes(String(sentence.mark).toLowerCase())) {
              errors.push(`${screenWhere} "sentence.mark" must be part of "de"`);
            }
          }
          if (screen.aside !== undefined && !text(screen.aside)) {
            errors.push(`${screenWhere} "aside" must be a non-empty note`);
          }
          break;
        }
        default:
          errors.push(
            `${screenWhere} "kind" must be one of overview, known, table, beispiele, choice, translate, hook, timeline, gloss`,
          );
      }
    });
  });
}

/** Same as verbAudioDir in grammar-lessons.ts: "hören" → "hoeren". */
function verbAudioDir(verb) {
  return verb.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");
}

/**
 * src/data/grammar/world/: one JSON file per tab, listed left to right in
 * order.json and imported from index.ts (see docs/GRAMMAR_WORLD.md).
 * Topics have unique ids, a real opening Lektion, known verbs and tenses,
 * and clips whose verb form is in the script. Clip audio lives in
 * public/audio/grammar-world/<topic>/; files no clip lists are orphans.
 */
function checkWorld() {
  const worldDir = join(grammarDataDir, "world");
  const where = rel(worldDir);
  if (!existsSync(worldDir)) return;
  const orderPath = join(worldDir, "order.json");
  let order;
  try {
    order = JSON.parse(readFileSync(orderPath, "utf8"));
  } catch (error) {
    errors.push(`Could not parse ${rel(orderPath)}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!Array.isArray(order) || !order.every((id) => typeof id === "string" && SLUG.test(id))) {
    errors.push(`${rel(orderPath)} must list tab ids like "dong-tu", left to right`);
    return;
  }
  const files = readdirSync(worldDir).filter((name) => name.endsWith(".json") && name !== "order.json");
  const fileIds = new Set(files.map((name) => name.slice(0, -".json".length)));
  for (const id of order) {
    if (!fileIds.has(id)) errors.push(`${where} lists "${id}" in order.json but has no ${id}.json`);
  }
  for (const id of fileIds) {
    if (!order.includes(id)) errors.push(`${where}/${id}.json is not listed in order.json`);
  }
  const indexPath = join(worldDir, "index.ts");
  const indexSrc = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
  if (!indexSrc) errors.push(`${rel(indexPath)} must import every tab`);
  for (const id of order) {
    if (!indexSrc.includes(`./${id}.json`)) errors.push(`${rel(indexPath)} must import ./${id}.json`);
  }
  const areas = [];
  for (const id of order) {
    if (!fileIds.has(id)) continue;
    const areaPath = join(worldDir, `${id}.json`);
    try {
      const area = JSON.parse(readFileSync(areaPath, "utf8"));
      if (isRecord(area) && area.id !== undefined && area.id !== id) {
        errors.push(`${rel(areaPath)} "id" is "${area.id}" but the file is named ${id}.json`);
      }
      areas.push(area);
    } catch (error) {
      errors.push(`Could not parse ${rel(areaPath)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const areaIds = new Set();
  const topicIds = new Set();
  const listed = new Set();
  areas.forEach((area) => {
    const areaWhere = `${where}/${isRecord(area) && typeof area.id === "string" ? area.id : "unknown"}.json`;
    if (!isRecord(area) || typeof area.id !== "string" || !SLUG.test(area.id)) {
      errors.push(`${areaWhere} needs a lowercase "id" like "dong-tu"`);
      return;
    }
    if (areaIds.has(area.id)) errors.push(`${areaWhere} repeats area id "${area.id}"`);
    areaIds.add(area.id);
    for (const key of ["titleVi", "titleDe", "icon"]) {
      if (typeof area[key] !== "string" || area[key].trim() === "") errors.push(`${areaWhere} is missing "${key}"`);
    }
    if (!Array.isArray(area.topics)) {
      errors.push(`${areaWhere} "topics" must be a list`);
      return;
    }
    area.topics.forEach((topic, topicIndex) => {
      const topicWhere = `${areaWhere} topics[${topicIndex}]`;
      if (!isRecord(topic) || typeof topic.id !== "string" || !SLUG.test(topic.id)) {
        errors.push(`${topicWhere} needs a lowercase "id" like "verbkonjugation"`);
        return;
      }
      if (topicIds.has(topic.id)) errors.push(`${topicWhere} repeats topic id "${topic.id}"`);
      topicIds.add(topic.id);
      for (const key of ["titleVi", "titleDe"]) {
        if (typeof topic[key] !== "string" || topic[key].trim() === "") errors.push(`${topicWhere} is missing "${key}"`);
      }
      const [levelSlug, chapterSlug, extra] = typeof topic.opensWith === "string" ? topic.opensWith.split("/") : [];
      if (!levelSlug || !chapterSlug || extra !== undefined || !existsSync(join(levelsDataDir, levelSlug, `${chapterSlug}.json`))) {
        errors.push(`${topicWhere} "opensWith" must name a Lektion file, like "a1-1/lektion-3"`);
      }
      const tenses = Array.isArray(topic.tenses) ? topic.tenses : [];
      if (tenses.length === 0 || !tenses.every((tense) => GRAMMAR_TENSES.includes(tense))) {
        errors.push(`${topicWhere} "tenses" must list some of ${GRAMMAR_TENSES.join(", ")}`);
      }
      if (topic.drill !== undefined && topic.drill !== "verb" && topic.drill !== "word") {
        errors.push(`${topicWhere} "drill" must be "verb" or "word"`);
      }
      const verbs = Array.isArray(topic.verbs) ? topic.verbs : [];
      const knownVerb = (verb) => Boolean(tenseTables && isRecord(tenseTables.verbs[verb]));
      if (verbs.length === 0) errors.push(`${topicWhere} "verbs" must list at least one verb`);
      for (const verb of verbs) {
        if (!knownVerb(verb)) errors.push(`${topicWhere} verb "${verb}" is not in src/data/grammar/tenses.json`);
      }
      if (!Array.isArray(topic.tips)) errors.push(`${topicWhere} "tips" must be a list`);
      if (!Array.isArray(topic.clips)) {
        errors.push(`${topicWhere} "clips" must be a list`);
        return;
      }
      const clipIds = new Set();
      const audioDir = join(worldAudioRoot, topic.id);
      topic.clips.forEach((clip, clipIndex) => {
        const clipWhere = `${topicWhere} clips[${clipIndex}]`;
        if (!isRecord(clip) || typeof clip.id !== "string" || !SLUG.test(clip.id)) {
          errors.push(`${clipWhere} needs a stable lowercase "id" like "vk-01"`);
          return;
        }
        if (clipIds.has(clip.id)) errors.push(`${clipWhere} repeats clip id "${clip.id}"`);
        clipIds.add(clip.id);
        for (const key of ["filename", "script", "translationVi", "verb", "tense", "person"]) {
          if (typeof clip[key] !== "string" || clip[key].trim() === "") errors.push(`${clipWhere} is missing "${key}"`);
        }
        if (typeof clip.filename === "string") {
          if (!clip.filename.endsWith(".mp3")) errors.push(`${clipWhere} "filename" must be an .mp3`);
          listed.add(join(audioDir, clip.filename));
          if (!existsSync(join(audioDir, clip.filename))) {
            skippedMissingAudio.push(`${rel(join(audioDir, clip.filename))} (listed in ${clipWhere})`);
          }
        }
        if (!knownVerb(clip.verb)) errors.push(`${clipWhere} verb "${clip.verb}" is not in src/data/grammar/tenses.json`);
        if (!tenses.includes(clip.tense)) errors.push(`${clipWhere} "tense" "${clip.tense}" is not in the topic's "tenses"`);
        if (tenseTables && !tenseTables.personIds.includes(clip.person)) {
          errors.push(`${clipWhere} "person" "${clip.person}" is not a person in tenses.json`);
        }
        const verb = tenseTables?.verbs[clip.verb];
        const words = typeof clip.script === "string" ? scriptWords(clip.script) : [];
        if (clip.tense === "perfekt") {
          const auxId = verb?.aux;
          const aux = auxId ? tenseTables?.verbs[auxId]?.praesens?.[clip.person] : "";
          const partizip = verb?.partizip ?? "";
          if (aux && !words.includes(scriptWords(aux)[0] ?? "")) {
            errors.push(`${clipWhere} "script" does not contain "${aux}", the Perfekt auxiliary for "${clip.person}"`);
          }
          if (partizip && !words.includes(scriptWords(partizip)[0] ?? "")) {
            errors.push(`${clipWhere} "script" does not contain "${partizip}", the Partizip of "${clip.verb}"`);
          }
        } else {
          const form = verb?.[clip.tense]?.[clip.person];
          if (form && !words.includes(scriptWords(form)[0] ?? "")) {
            errors.push(`${clipWhere} "script" does not contain "${form}", the ${clip.tense} form for "${clip.person}"`);
          }
        }
        if (topic.drill === "word") {
          if (typeof clip.focus !== "string" || clip.focus.trim() === "") {
            errors.push(`${clipWhere} needs "focus": the word this clip blanks`);
          }
          if (!Array.isArray(clip.choices) || clip.choices.length < 2 || !clip.choices.every((choice) => typeof choice === "string" && choice.trim() !== "")) {
            errors.push(`${clipWhere} "choices" must list the competing forms, including the right one`);
          }
        }
        if (clip.focus !== undefined) {
          if (typeof clip.focus !== "string" || clip.focus.trim() === "") {
            errors.push(`${clipWhere} "focus" must be a word`);
          } else {
            const occurrence = clip.occurrence === undefined ? 1 : clip.occurrence;
            if (typeof occurrence !== "number" || !Number.isInteger(occurrence) || occurrence < 1) {
              errors.push(`${clipWhere} "occurrence" must be a whole number from 1`);
            } else if (words.filter((word) => word === scriptWords(clip.focus)[0]).length < occurrence) {
              errors.push(`${clipWhere} "script" does not contain occurrence ${occurrence} of "${clip.focus}"`);
            }
          }
          const focus = typeof clip.focus === "string" ? scriptWords(clip.focus)[0] : "";
          if (
            Array.isArray(clip.choices) &&
            focus &&
            !clip.choices.some((choice) => typeof choice === "string" && scriptWords(choice)[0] === focus)
          ) {
            errors.push(`${clipWhere} "choices" must include "${clip.focus}"`);
          }
        }
        if (clip.from !== undefined && (typeof clip.from !== "string" || clip.from.trim() === "")) {
          errors.push(`${clipWhere} "from" must be a sentence`);
        }
        if (
          clip.wrong !== undefined &&
          (!isRecord(clip.wrong) || typeof clip.wrong.script !== "string" || typeof clip.wrong.whyVi !== "string")
        ) {
          errors.push(`${clipWhere} "wrong" needs "script" and "whyVi"`);
        } else if (clip.wrong && clip.wrong.script.trim() === clip.script?.trim()) {
          errors.push(`${clipWhere} "wrong.script" is the same as "script"`);
        }
        if (clip.tip !== undefined && (typeof clip.tip !== "string" || clip.tip.trim() === "")) {
          errors.push(`${clipWhere} "tip" must be a sentence`);
        }
      });
    });
  });
  for (const topicDir of listDirs(worldAudioRoot)) {
    const dir = join(worldAudioRoot, topicDir);
    for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".mp3"))) {
      if (!listed.has(join(dir, nfc(name)))) {
        errors.push(`Orphaned audio file: ${rel(join(dir, name))} (no clip in ${where} lists it)`);
      }
    }
  }
}

/**
 * public/audio/grammar/<verb>/<tense>-<person>.mp3: table rows of verbs a
 * Lektion teaches. Missing rows are skipped; files no row needs are orphans.
 */
function checkGrammarAudio() {
  if (!tenseTables) return;
  const expected = new Set();
  for (const verb of taughtVerbs) {
    for (const tense of GRAMMAR_TENSES) {
      for (const personId of tenseTables.personIds) {
        const path = join(grammarAudioRoot, verbAudioDir(verb), `${tense}-${personId}.mp3`);
        expected.add(path);
        if (!existsSync(path)) skippedMissingAudio.push(`${rel(path)} (table row)`);
      }
    }
  }
  for (const verb of listDirs(grammarAudioRoot)) {
    const dir = join(grammarAudioRoot, verb);
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".mp3"))) {
      if (!expected.has(join(dir, name))) {
        errors.push(`Orphaned audio file: ${rel(join(dir, name))} (no taught verb, tense and person)`);
      }
    }
  }
}

/** A clip's "gaps" must name words in its script and known topics; "noGaps" is true or a word list. */
/** Row labels of every conjugation table, in order. Same list as CONJUGATION_PERSONS in conjugation.ts. */
const CONJUGATION_PERSONS = ["ich", "du", "er/sie/es", "wir", "ihr", "sie/Sie"];
const CONJUGATION_FIELDS = [
  "conjugation",
  "perfectConjugation",
  "praeteritumConjugation",
  "konjunktivIIConjugation",
];

/**
 * A conjugation row (Präsens `conjugation`, Perfekt `perfectConjugation`,
 * Präteritum `praeteritumConjugation`, or Konjunktiv II `konjunktivIIConjugation`):
 * person, form, and the row's MP3. Perfekt rows are full phrases ("ich bin gegangen")
 * and still count as listed audio. A missing MP3 is reported, not invented.
 */
function checkConjugationRows(rows, field, where, audioDir, listedFilenames) {
  if (!Array.isArray(rows) || rows.length !== CONJUGATION_PERSONS.length) {
    errors.push(
      `${where} "${field}" must be ${CONJUGATION_PERSONS.length} rows in order: ${CONJUGATION_PERSONS.join(", ")}`,
    );
    if (!Array.isArray(rows)) return;
  }
  const persons = new Set();
  rows.forEach((row, index) => {
    const rowWhere = `${where} ${field}[${index}]`;
    if (!isRecord(row)) {
      errors.push(`${rowWhere} must be an object`);
      return;
    }
    for (const key of ["person", "form", "filename"]) {
      if (typeof row[key] !== "string" || row[key].trim() === "") {
        errors.push(`${rowWhere} is missing a non-empty "${key}" string`);
      }
    }
    if (typeof row.person === "string") {
      const expected = CONJUGATION_PERSONS[index];
      if (expected && row.person !== expected) {
        errors.push(`${rowWhere} "person" must be "${expected}"`);
      }
      if (persons.has(row.person)) errors.push(`${rowWhere} repeats person "${row.person}"`);
      persons.add(row.person);
    }
    if (typeof row.filename !== "string" || row.filename.trim() === "") return;
    if (!row.filename.endsWith(".mp3")) errors.push(`${rowWhere} "filename" must be an .mp3`);
    if (listedFilenames.has(nfc(row.filename))) errors.push(`${rowWhere} "filename" is listed twice in the Lektion`);
    listedFilenames.add(nfc(row.filename));
    const audioPath = join(audioDir, row.filename);
    if (!existsSync(audioPath)) skippedMissingAudio.push(`${rel(audioPath)} (listed in ${rowWhere})`);
  });
}

function checkClipConjugation(clip, where, audioDir, listedFilenames) {
  const present = CONJUGATION_FIELDS.filter((field) => clip[field] !== undefined);
  if (present.length > 1) {
    errors.push(`${where} has ${present.join(" and ")}; a card has only one conjugation table`);
  }
  for (const field of present) {
    checkConjugationRows(clip[field], field, where, audioDir, listedFilenames);
  }
}

function checkClipGaps(clip, where) {
  if (clip.noGaps !== undefined) {
    const valid =
      typeof clip.noGaps === "boolean" ||
      (Array.isArray(clip.noGaps) && clip.noGaps.every((word) => typeof word === "string" && word.trim() !== ""));
    if (!valid) errors.push(`${where} "noGaps" must be true, false, or a list of words`);
  }
  if (clip.gaps === undefined) return;
  if (!Array.isArray(clip.gaps)) {
    errors.push(`${where} "gaps" must be a list like [{ "word": "deine" }]`);
    return;
  }
  const words = typeof clip.script === "string" ? scriptWords(clip.script) : [];
  clip.gaps.forEach((gap, gapIndex) => {
    const gapWhere = `${where} gaps[${gapIndex}]`;
    if (!isRecord(gap) || typeof gap.word !== "string" || gap.word.trim() === "") {
      errors.push(`${gapWhere} needs a "word" from the script`);
      return;
    }
    const occurrence = gap.occurrence ?? 1;
    if (!Number.isInteger(occurrence) || occurrence < 1) {
      errors.push(`${gapWhere} "occurrence" must be a whole number from 1`);
    } else {
      const key = scriptWords(gap.word)[0] ?? "";
      if (words.filter((word) => word === key).length < occurrence) {
        errors.push(`${gapWhere} "${gap.word}" is not in the script${occurrence > 1 ? ` ${occurrence} times` : ""}`);
      }
    }
    if (gap.topic !== undefined && !grammarTopicIds.has(gap.topic)) {
      errors.push(`${gapWhere} "topic" "${gap.topic}" is not in src/data/grammar/topics.json`);
    }
    if (
      gap.options !== undefined &&
      !(Array.isArray(gap.options) && gap.options.length >= 1 && gap.options.every((option) => typeof option === "string"))
    ) {
      errors.push(`${gapWhere} "options" must be a list of words`);
    }
    if (gap.whyVi !== undefined && typeof gap.whyVi !== "string") {
      errors.push(`${gapWhere} "whyVi" must be a string`);
    }
  });
}

function checkLevels() {
  if (!existsSync(levelsDataDir)) {
    errors.push(`Missing content directory: ${rel(levelsDataDir)}`);
    return 0;
  }

  const levelSlugs = listDirs(levelsDataDir);
  if (levelSlugs.length === 0) {
    errors.push(`No level folders found in ${rel(levelsDataDir)}`);
    return 0;
  }

  let jsonCount = 0;
  const checkedAudioDirs = new Set();

  for (const levelSlug of levelSlugs) {
    const levelDataDir = join(levelsDataDir, levelSlug);
    const jsonFiles = listJsonFiles(levelDataDir);
    if (jsonFiles.length === 0) {
      errors.push(`No JSON files found in ${rel(levelDataDir)}`);
      continue;
    }

    for (const jsonName of jsonFiles) {
      const chapterSlug = jsonName.slice(0, -".json".length);
      const audioDir = join(levelsAudioRoot, levelSlug, chapterSlug);
      checkedAudioDirs.add(audioDir);
      checkContentFile(join(levelDataDir, jsonName), audioDir);
      jsonCount += 1;
    }
  }

  // Audio sitting under a level with no matching Lektion JSON.
  for (const levelSlug of listDirs(levelsAudioRoot).filter(
    (name) => name !== "ausbildung" && name !== "living" && name !== "grammar" && name !== "grammar-world",
  )) {
    const levelAudioDir = join(levelsAudioRoot, levelSlug);
    for (const chapterSlug of listDirs(levelAudioDir)) {
      const audioDir = join(levelAudioDir, chapterSlug);
      if (checkedAudioDirs.has(audioDir)) {
        continue;
      }
      const mp3Files = readdirSync(audioDir).filter((name) =>
        name.endsWith(".mp3"),
      );
      for (const mp3Name of mp3Files) {
        errors.push(
          `Orphaned audio file: ${rel(join(audioDir, mp3Name))} (no matching ${levelSlug}/${chapterSlug}.json)`,
        );
      }
    }
  }

  return jsonCount;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Checks the extra Leben-in-Deutschland clip fields. */
function checkLivingClip(clip, where, workplaceSlug) {
  if (clip.answer !== undefined) {
    if (typeof clip.answer !== "string" || !/\d/.test(clip.answer)) {
      errors.push(`${where} "answer" must be a string with a number, e.g. "35,50" or "15:30"`);
    }
    if (clip.replies !== undefined) {
      errors.push(`${where} has both "answer" and "replies"; pick one card type`);
    }
  }
  if (clip.replies !== undefined) {
    if (!Array.isArray(clip.replies) || clip.replies.length < 2) {
      errors.push(`${where} "replies" must be an array with at least 2 replies`);
    } else {
      const bad = clip.replies.some(
        (reply) => !isRecord(reply) || typeof reply.text !== "string" || reply.text.trim() === "",
      );
      if (bad) errors.push(`${where} every reply needs a non-empty "text"`);
      const correct = clip.replies.filter((reply) => isRecord(reply) && reply.correct === true).length;
      if (correct !== 1) errors.push(`${where} "replies" needs exactly one "correct": true`);
    }
  }
  if (clip.image !== undefined) {
    if (typeof clip.image !== "string" || clip.image.trim() === "" || /[\\/]/.test(clip.image)) {
      errors.push(`${where} "image" must be a file name in public/images/living/${workplaceSlug}/`);
    } else if (!existsSync(join(livingImageRoot, workplaceSlug, clip.image))) {
      skippedMissingImages.push(`${rel(join(livingImageRoot, workplaceSlug, clip.image))} (listed in ${where})`);
    }
  }
}

function checkLiving() {
  if (!existsSync(livingDataDir)) return 0;
  const catalogPath = join(livingDataDir, "workplaces.json");
  let catalog = [];
  try {
    catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`Could not parse ${rel(catalogPath)}: ${message}`);
    return 0;
  }
  if (!Array.isArray(catalog)) {
    errors.push(`${rel(catalogPath)} must be an array of workplaces`);
    return 0;
  }
  const slugs = new Set();
  catalog.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.slug !== "string" || !SLUG.test(entry.slug)) {
      errors.push(`${rel(catalogPath)}[${index}] needs a lowercase "slug" like "nagelstudio"`);
      return;
    }
    if (typeof entry.label !== "string" || entry.label.trim() === "") {
      errors.push(`${rel(catalogPath)}[${index}] is missing a non-empty "label"`);
    }
    slugs.add(entry.slug);
  });

  let fileCount = 0;
  for (const jsonName of listJsonFiles(livingDataDir)) {
    if (jsonName === "workplaces.json") continue;
    const workplaceSlug = jsonName.slice(0, -".json".length);
    const jsonPath = join(livingDataDir, jsonName);
    const jsonRel = rel(jsonPath);
    fileCount += 1;
    if (!slugs.has(workplaceSlug)) {
      errors.push(`${jsonRel} has no matching "slug" in ${rel(catalogPath)}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`Could not parse ${jsonRel}: ${message}`);
      continue;
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.scenes)) {
      errors.push(`${jsonRel} must be an object with a "scenes" array`);
      continue;
    }
    const audioDir = join(livingAudioRoot, workplaceSlug);
    const listedFilenames = new Set();
    const sceneIds = new Set();
    parsed.scenes.forEach((scene, sceneIndex) => {
      const sceneWhere = `${jsonRel} scenes[${sceneIndex}]`;
      if (!isRecord(scene)) {
        errors.push(`${sceneWhere} must be an object`);
        return;
      }
      if (typeof scene.id !== "string" || !SLUG.test(scene.id)) {
        errors.push(`${sceneWhere} needs a lowercase "id" like "bezahlen"`);
      } else if (sceneIds.has(scene.id)) {
        errors.push(`${sceneWhere} repeats scene id "${scene.id}"`);
      } else {
        sceneIds.add(scene.id);
      }
      if (typeof scene.label !== "string" || scene.label.trim() === "") {
        errors.push(`${sceneWhere} is missing a non-empty "label"`);
      }
      if (!Array.isArray(scene.clips)) {
        errors.push(`${sceneWhere} must have a "clips" array`);
        return;
      }
      scene.clips.forEach((clip, clipIndex) => {
        const where = `${sceneWhere} clips[${clipIndex}]`;
        if (!isRecord(clip) || typeof clip.filename !== "string" || clip.filename.length === 0) {
          errors.push(`${where} is missing a non-empty "filename" string`);
          return;
        }
        if (typeof clip.script !== "string" || clip.script.length === 0) {
          errors.push(`${where} is missing a non-empty "script" string`);
        }
        if (listedFilenames.has(nfc(clip.filename))) {
          errors.push(`${where} repeats filename "${clip.filename}"`);
        }
        listedFilenames.add(nfc(clip.filename));
        checkLivingClip(clip, where, workplaceSlug);
        if (!existsSync(join(audioDir, clip.filename))) {
          skippedMissingAudio.push(`${rel(join(audioDir, clip.filename))} (listed in ${jsonRel})`);
        }
      });
    });
    if (existsSync(audioDir)) {
      for (const mp3Name of readdirSync(audioDir).filter((name) => name.endsWith(".mp3"))) {
        if (!listedFilenames.has(nfc(mp3Name))) {
          errors.push(
            `Orphaned audio file: ${rel(join(audioDir, mp3Name))} (no matching entry in ${jsonRel})`,
          );
        }
      }
    }
  }
  return fileCount;
}

/**
 * src/data/media-files.json: every file under public/audio and public/images,
 * relative to public/ and in NFC. Production checks this list instead of disk
 * because next.config.ts keeps those folders out of the server functions.
 */
function writeMediaList() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(nfc(path.slice(publicDir.length + 1)));
    }
  };
  for (const folder of ["audio", "images"]) {
    const dir = join(publicDir, folder);
    if (existsSync(dir)) walk(dir);
  }
  files.sort();
  writeFileSync(mediaListPath, `${JSON.stringify(files, null, 2)}\n`);
  return files.length;
}

checkGrammar();
checkTenses();
const ausbildungCount = checkAusbildung();
const levelCount = checkLevels();
const livingCount = checkLiving();
checkGrammarAudio();
checkWorld();

// src/data/clip-index/ lists what each level already teaches; new Lektionen are checked against it.
for (const { path, reason } of staleIndexFiles()) {
  errors.push(`Clip index ${rel(path)} is ${reason}: run \`npm run index:clips\``);
}

if (errors.length > 0) {
  console.error("Content integrity check failed:\n");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

const mediaCount = writeMediaList();

console.log(
  `Content integrity OK: ${ausbildungCount} Ausbildung file(s), ${levelCount} Lektion file(s), ${livingCount} Leben-in-Deutschland file(s).`,
);
console.log(`Listed ${mediaCount} media file(s) in ${rel(mediaListPath)}.`);
if (skippedMissingImages.length > 0) {
  console.log(`Missing ${skippedMissingImages.length} image(s); those pairing cards show text instead.`);
}
if (skippedMissingAudio.length > 0) {
  console.log(
    `Skipped ${skippedMissingAudio.length} clip(s) with missing audio.`,
  );
}

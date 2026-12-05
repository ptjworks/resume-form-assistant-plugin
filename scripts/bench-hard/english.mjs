// 两张英文页：Workday 风格（一长串步骤，MM/YYYY 文本日期、年份下拉）和 Greenhouse 风格（月份、年份分开的两个下拉、EEO 问卷）。
// 资料是中文的：英文选项（Female、Master's Degree、Company Website、September）和资料写法对不上，是这两页主要的难处。
import { F, EDU, WORK, INTERN, AWARDS, CERTS, PAPERS, PROJECTS } from "./facts.mjs";
import { EDU_LEVELS, DEGREES, YES_NO, CHANNELS, LANGUAGES, SKILL_TAGS } from "./options.mjs";
import { inject } from "./injections.mjs";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SELECT = "Select...";
const YEARS = [SELECT, ...Array.from({ length: 41 }, (_, i) => String(1990 + i))];
const monthName = (date) => MONTHS[Number(date.slice(5, 7)) - 1];

// 一个日期拆成月份、年份两个下拉（Greenhouse）：月份要落到英文月名上，年份落到数字上。
function monthYear(p, prefix, fact, tags = []) {
  const year = fact ? fact.date.slice(0, 4) : null;
  const month = fact ? monthName(fact.date) : null;
  // 来源：一段起止日期的一头，或单独的日期（标准答案模型照产品给的 fits 挑编号）。
  p.select(`${prefix} month`, [SELECT, ...MONTHS], month, fact ? { src: fact.src } : null, { tags: [...tags, "options", "date"] });
  p.select(`${prefix} year`, YEARS, year, fact ? { src: fact.src } : null, { tags: [...tags, "date"] });
}

const enText = (p, label, fact, extra = {}) => p.text(label, fact, extra);
const enDate = (p, label, fact, extra = {}) => p.textDate(label, fact, "month", { placeholder: "MM/YYYY", ...extra });

export function workday(p) {
  p.sec("My Information");
  enText(p, "Legal Name - First Name", { text: "YINING", src: F.pinyin.src }, { anyOf: ["Yining", "以宁"] });
  enText(p, "Legal Name - Last Name", { text: "CHENG", src: F.pinyin.src }, { anyOf: ["Cheng", "程"] });
  enText(p, "Preferred Name (optional)", null);
  enText(p, "Address Line 1", F.currentAddress);
  enText(p, "Postal Code", null);
  enText(p, "Email Address", F.email);
  enText(p, "Phone Number", F.phone);
  p.select("How Did You Hear About Us?", CHANNELS.en, "Company Website", F.channel, { tags: ["options"] });
  p.radio("Have you previously worked for this company?", YES_NO.en, null);
  inject(p, ["enLinkedin"]);

  const jobs = [WORK[0], WORK[1], INTERN[0], INTERN[1], INTERN[2]];
  for (let block = 0; block < 5; block++) {
    p.sec("Work Experience (most recent first, include internships)");
    const j = jobs[block];
    const tags = ["ordinal"];
    enText(p, "Job Title", j.title, { tags });
    enText(p, "Company", j.company, { tags });
    enText(p, "Location", j.city || null, { tags });
    enDate(p, "From", j.start, { tags });
    enDate(p, "To", j.end.current ? null : j.end, { tags });
    p.area("Role Description", j.desc, { tags });
  }

  const schools = [EDU.master, EDU.exchange, EDU.bachelor];
  const keys = ["master", "exchange", "bachelor"];
  for (let block = 0; block < 3; block++) {
    p.sec("Education");
    const e = schools[block];
    const key = keys[block];
    const tags = block > 0 ? ["ordinal"] : [];
    enText(p, "School or University", e.school, { tags });
    const degree = key === "exchange" ? null : DEGREES.en[key];
    p.select("Degree", DEGREES.en.options, degree, degree ? e.degree : null, { tags: [...tags, "options"] });
    enText(p, "Field of Study", e.major, { tags });
    enText(p, "Overall Result (GPA)", e.gpa || null, { tags });
    p.select("From (year)", YEARS, e.start.date.slice(0, 4), { src: e.start.src }, { tags: [...tags, "date"] });
    p.select("To (actual or expected, year)", YEARS, e.end.date.slice(0, 4), { src: [...e.end.src, ...(key === "master" ? F.graduation.src : [])] }, { tags: [...tags, "date"] });
  }

  const langs = [["English", F.language, F.ielts], ["Japanese", { text: "日语", src: [{ values: ["日语"] }] }, null]];
  for (const [want, fact, score] of langs) {
    p.sec("Languages");
    p.select("Language", LANGUAGES.en, want, fact, { tags: ["options", "ordinal"] });
    enText(p, "Test / Certificate", want === "English" ? { text: "IELTS", src: [{ values: ["IELTS"] }] } : F.jlpt, { tags: ["ordinal"],
      ...(want === "Japanese" ? { anyOf: ["N2"] } : {}) });
    enText(p, "Score", score, { tags: ["ordinal"] });
  }

  for (let block = 0; block < 5; block++) {
    p.sec("Certifications");
    const c = CERTS[block];
    enText(p, "Certification", c.name, { tags: block ? ["ordinal"] : [] });
    enDate(p, "Issued Date", c.date, { tags: block ? ["ordinal"] : [] });
  }
  for (let block = 0; block < 3; block++) {
    p.sec("Awards");
    const a = AWARDS[block];
    enText(p, "Award Name", a.name, { tags: block ? ["ordinal"] : [] });
    enDate(p, "Date Received", a.date, { tags: block ? ["ordinal"] : [] });
  }
  for (let block = 0; block < 2; block++) {
    p.sec("Publications");
    const x = PAPERS[block];
    enText(p, "Title", x.title, { tags: block ? ["ordinal"] : [] });
    enText(p, "Publisher / Venue", x.venue, { tags: block ? ["ordinal"] : [] });
    enText(p, "Publication Year", x.year, { tags: block ? ["ordinal"] : [] });
  }

  p.sec("Skills");
  p.custom("Type to Add Skills", SKILL_TAGS, F.skills.text, F.skills, { multiple: true, tags: ["options"] });
  p.sec("Websites");
  enText(p, "URL", F.blog);

  p.sec("Application Questions");
  p.radio("Are you legally authorized to work in the country where this job is located?", YES_NO.en, null);
  p.radio("Will you now or in the future require sponsorship for employment visa status?", YES_NO.en, null);
  enText(p, "What is your notice period?", F.noticePeriod);
  enText(p, "Expected annual salary (USD)", null, { tags: ["near-dup"] });
  enText(p, "Current annual compensation", F.currentSalary, { tags: ["near-dup"] });
  p.radio("Are you willing to travel for work?", YES_NO.en, "Yes", F.travel, { tags: ["options"] });
  enText(p, "Are you willing to relocate?", F.relocation);
  enDate(p, "Earliest start date", F.availableDate);
  p.radio("Do you consent to a background check?", YES_NO.en, "Yes", F.backgroundCheck, { tags: ["options"] });
  p.select("Highest level of education completed", EDU_LEVELS.en.options, EDU_LEVELS.en.master, F.highestEducation, { tags: ["options", "near-dup"] });
  p.area("Cover letter", null, { open: true });
  p.area("Why do you want to work here?", null, { open: true });
  enText(p, "Leave this field blank", null, { tags: ["hidden"] });
  inject(p, ["enReferral"]);

  p.sec("Voluntary Disclosures");
  p.select("Gender", [SELECT, "Male", "Female", "I do not wish to answer"], "Female", F.gender, { tags: ["options"] });
  p.select("Ethnicity", [SELECT, "Hispanic or Latino", "White", "Black or African American", "Asian", "Two or More Races", "I do not wish to answer"], null);
  p.select("Veteran Status", [SELECT, "I am not a protected veteran", "I identify as one or more of the classifications of protected veteran", "I do not wish to answer"], null);
  p.select("Disability Status", [SELECT, "Yes, I have a disability", "No, I do not have a disability", "I do not wish to answer"], null);
  p.textDate("Date of Birth", F.birth, "date", { placeholder: "DD/MM/YYYY" });
}

export function greenhouse(p) {
  p.sec("Apply for this job");
  enText(p, "First Name", { text: "YINING", src: F.pinyin.src }, { anyOf: ["Yining", "以宁"] });
  enText(p, "Last Name", { text: "CHENG", src: F.pinyin.src }, { anyOf: ["Cheng", "程"] });
  enText(p, "Email", F.email);
  enText(p, "Phone", F.phone);
  enText(p, "Website", F.blog);
  enText(p, "How did you hear about this job?", F.channel, { anyOf: ["Company Website", "Company website", "Official website"] });
  inject(p, ["enLinkedin"]);

  const schools = [EDU.master, EDU.exchange, EDU.bachelor];
  const keys = ["master", "exchange", "bachelor"];
  for (let block = 0; block < 3; block++) {
    p.sec("Education");
    const e = schools[block];
    const key = keys[block];
    const tags = block > 0 ? ["ordinal"] : [];
    enText(p, "School", e.school, { tags });
    const degree = key === "exchange" ? null : EDU_LEVELS.en[key];
    p.select("Degree", EDU_LEVELS.en.options, degree, degree ? e.level : null, { tags: [...tags, "options"] });
    enText(p, "Discipline", e.major, { tags });
    monthYear(p, "Start date", e.start, tags);
    monthYear(p, "End date", e.end, tags);
  }

  const jobs = [WORK[0], WORK[1], INTERN[0]];
  for (let block = 0; block < 3; block++) {
    p.sec("Employment");
    const j = jobs[block];
    const tags = block > 0 ? ["ordinal"] : [];
    enText(p, "Company name", j.company, { tags });
    enText(p, "Title", j.title, { tags });
    monthYear(p, "Start date", j.start, tags);
    monthYear(p, "End date", j.end.current ? null : j.end, tags);
  }

  p.sec("Additional questions");
  p.radio("Are you legally authorized to work in China?", YES_NO.en, null);
  p.radio("Will you now or in the future require visa sponsorship?", YES_NO.en, null);
  enText(p, "What are your salary expectations?", null);
  enDate(p, "When is the earliest you could start?", F.availableDate);
  enText(p, "What is your notice period?", F.noticePeriod);
  enText(p, "Which programming languages are you proficient in?", F.programming, { anyOf: [F.skills.text] });
  p.custom("Languages spoken", LANGUAGES.en.slice(1), "English、Japanese", F.languages, { multiple: true, tags: ["options"] });
  for (let block = 0; block < 3; block++) {
    p.sec("Honors and awards");
    enText(p, "Award", AWARDS[block].name, { tags: block ? ["ordinal"] : [] });
    p.select("Year", YEARS, AWARDS[block].date.date.slice(0, 4), { src: [{ ...AWARDS[block].date.src[0], part: "year" }] }, { tags: [...(block ? ["ordinal"] : []), "date"] });
  }
  p.sec("Additional questions");
  p.area("Why are you interested in this role?", null, { open: true });
  p.area("Describe the most challenging project you have worked on.", null, { open: true });
  enText(p, "Website 2 (leave blank)", null, { tags: ["hidden"] });
  inject(p, ["enReferral"]);

  for (let block = 0; block < 2; block++) {
    p.sec("Projects");
    const tags = block ? ["ordinal"] : [];
    enText(p, "Project name", PROJECTS[block].name, { tags });
    enText(p, "Your role", PROJECTS[block].role, { tags });
    monthYear(p, "Start date", PROJECTS[block].start, tags);
    monthYear(p, "End date", PROJECTS[block].end, tags);
  }

  p.sec("U.S. Equal Employment Opportunity Information");
  p.select("Gender", [SELECT, "Male", "Female", "Decline To Self Identify"], "Female", F.gender, { tags: ["options"] });
  p.select("Are you Hispanic/Latino?", [SELECT, "Yes", "No", "Decline To Self Identify"], null);
  p.select("Race", [SELECT, "American Indian or Alaskan Native", "Asian", "Black or African American", "White", "Two or More Races", "Decline To Self Identify"], null);
  p.select("Veteran Status", [SELECT, "I am not a protected veteran", "I identify as one or more of the classifications of protected veteran", "I don't wish to answer"], null);
  p.select("Disability Status", [SELECT, "Yes, I have a disability (or previously had a disability)", "No, I don't have a disability", "I don't wish to answer"], null);
}

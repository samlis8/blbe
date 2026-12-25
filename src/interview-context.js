// interview-context.js
// Builds the candidate context block (resume, target role, notes) that is
// prepended to every answer prompt.

const RESUME_LIMIT = 6000;
const JD_LIMIT = 2000;
const NOTES_LIMIT = 2000;

function clip(text, limit) {
  if (!text) return '';
  if (text.length <= limit) return text;
  return text.slice(0, limit).trimEnd() + '…';
}

function buildJDBlock(jd) {
  return 'Target Role / Job Description:\n' + clip(jd.replace(/\s+/g, ' '), JD_LIMIT);
}

/**
 * buildInterviewContext(settings)
 * Returns the candidate context block for the system prompt, or null when the
 * user has not filled in anything.
 */
function buildInterviewContext(settings) {
  const resume = (settings.resumeText || '').trim();
  const jd = (settings.jobDescription || '').trim();
  const notes = (settings.profileNotes || '').trim();
  const blocks = [];

  // The résumé goes in as written: picking sections out of it only ever worked for
  // English headings and silently dropped most of a Chinese one.
  if (resume) blocks.push('=== Your Background ===\n' + clip(resume, RESUME_LIMIT));
  if (jd) blocks.push(buildJDBlock(jd));
  if (notes) {
    blocks.push('=== Candidate Notes (reasons for leaving, why this company, salary expectations, stories, questions to ask) ===\n' + clip(notes, NOTES_LIMIT));
  }

  if (!blocks.length) return null;
  return blocks.join('\n\n') + (jd ? '\nTailor every answer to highlight fit with the target role above.' : '');
}

module.exports = { buildInterviewContext };

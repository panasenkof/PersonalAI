/** Longest note text, the same for chat drafts, manual entry, import and merging. */
export const MAX_NOTE_BODY_CHARS = 200_000;
export const MAX_NOTE_TITLE_CHARS = 160;
/** One quoted passage and its replacement in a correction from the chat. */
export const MAX_CORRECTION_CHARS = 400;
/** Text added to the end of a note from the chat. The card shows it whole. */
export const MAX_ADDITION_CHARS = 2_000;
/** Each of the owner's two texts that go to the model with every request: about
 * 500–700 tokens. Measured in openspec/changes/about-me-profile/proposal.md. */
export const MAX_PROFILE_TEXT_CHARS = 2_000;
export const MAX_ALIAS_CHARS = 80;

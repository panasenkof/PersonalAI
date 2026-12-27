import { noteText } from "../local-memory/note-text";
import type { ChatDraft } from "./conversations";

/** A draft is shown and edited by the same rules as the note it becomes. */
export const draftNote = (d: ChatDraft) => ({ title: d.title, payload: { body: d.body }, kind: d.kind });
export const draftText = (d: ChatDraft) => noteText(draftNote(d), !d.private);
/** «Санёк — это Александр» is saved only when the owner saw it. A note with files
 * keeps the name as text, a private note gets no link to a person. */
export const draftNamesShown = (d: ChatDraft, files: boolean) =>
  Boolean(d.person && d.personAlias && !d.private && !d.photos && !files);

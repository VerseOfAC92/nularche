# Nularche Privacy Policy

*Last updated: 13 December 2026 (meeting notes and voice typing)*

Nularche is a free, open-source notes app that runs on your own computer. It is made by VerseOfAC
(verseofac@gmail.com). This policy explains what happens to your data when you use Nularche, including
when you connect Google Drive or Google Calendar.

## The short version

- Nularche has **no servers, no accounts and no analytics**. We never receive your notes, files,
  calendars, passwords or Google data.
- Everything Nularche stores is on **your computer**, in the folder you choose, as ordinary files.
- When you connect Google Drive, Google Calendar, Apple iCloud Calendar or an AI service, Nularche on your
  computer talks **directly** to that service. Nothing passes through us.

## Data stored on your computer

- **Notes, attachments and settings** are plain files in your Nularche folder (your "Origin").
- **Sign-in tokens** for Google and app-specific passwords for Apple are encrypted with your operating
  system's credential store (Keychain on macOS, DPAPI on Windows, libsecret on Linux) and stay on that
  computer. They are never written to your notes folder or sent anywhere except to the service they belong to.
- **AI keys** you enter (for example a Gemini API key) are stored the same way.

You can delete all of this at any time by disconnecting the account in Settings and deleting your Nularche
folder.

## Google Drive

If you choose Google Drive as storage, Nularche asks for the `drive.file` permission only. With it,
Nularche can see and change **only the Nularche folder and the files it creates** in your Drive. It cannot
see any other file in your Drive.

Nularche uses this access solely to keep your Nularche folder on your computer and the Nularche folder in your
Drive in sync, so that the same notes appear on your other computers. Files you delete in Nularche are moved
to your Drive trash; you can restore them from there.

Only your own content is synced (notes, attachments, settings, comments, named versions, PDF highlights and
flashcard review state). Automatic version history, encrypted snapshots, AI records and calendar caches stay on each
computer. Locked notes stay encrypted in Drive, and when you lock
a note its unencrypted earlier copies are deleted from Drive for good. If you turn on end-to-end encryption, every file
is encrypted on your computer with a key derived from your passphrase before it is uploaded; the passphrase is never
stored or sent anywhere, and without it neither Google nor we can read the files.

## Google Calendar

If you connect Google Calendar, Nularche asks for permission to read your calendar list and to read and change
events. Nularche uses this access solely to show your calendars on its Calendar page and to create, edit or
delete events when you do so in Nularche. If you choose to sync a Nularche table with a calendar, dated rows
and events are kept in step. Event data stays on your computer (in your Nularche folder) and in your Google
Calendar.

## Use of Google user data

Nularche's use and transfer of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements. In particular:

- Google user data is used only to provide the Drive and Calendar features you turn on, inside the app on your
  computer.
- Google user data is **not** transferred to us or to anyone else, **not** used for advertising, **not** sold,
  and **not** used to train AI models.
- No person reads your Google data. Nularche has no servers, so there is no one at Nularche who could.

## Apple iCloud Calendar

If you connect an Apple iCloud calendar, Nularche uses the app-specific password you create to talk to
Apple's calendar server (CalDAV) directly from your computer, for the same purposes as Google Calendar above.

## AI features

Nularche AI works with the AI service you choose. In automatic mode, the text of your request and the
notes involved are sent from your computer to Google's Gemini API with your own key. In subscription mode,
your Claude, ChatGPT or Gemini app reads and edits notes through a local connection on your computer. Those
services handle data under their own privacy policies. Nularche never sends your notes to an AI service unless
you make a request.

- **Voice.** When you press the microphone, your speech is sent to Google's Gemini Live API (or, when its quota is
  used up, to the Gemini API for transcription) with your own key, together with the note you have open. The
  microphone is used only while a voice conversation is on, and audio is not stored by Nularche. Spoken answers
  come from Gemini or from your computer's or browser's own speech voice.
- **Hypomnema (AI memory).** Facts you approve are stored in your Origin (or only on your computer, if you choose)
  and are sent to Gemini as context with your requests. You can view, edit, turn off or delete them at any time.
- **Semantic search.** To search by meaning, the text of your notes (never locked or Crypta notes) is sent to
  Gemini's embedding API with your own key. Only the resulting numbers are kept, on your computer, and they are
  never synced.
- **Prooimion** (the daily summary) is built on your computer from your own data; it is sent to Gemini only if you
  ask Eidolon to read it aloud.

## Meeting notes and voice typing

- **Recordings.** When you record a meeting (Colloquium), the audio from your microphone and, if you choose, your
  computer's audio (or, in the browser, a tab you share) is saved as files in your Origin's `Attachments` folder. On a
  Mac, macOS asks once for "System Audio Recording"; Nularche never records your screen. Nularche shows a notice before
  your first recording; many countries require everyone in a meeting to agree to being recorded, and telling them is
  your responsibility.
- **Transcripts and meeting notes.** Each part of a recording is sent to Google's Gemini API with your own key to be
  transcribed, together with the names of the participants and your Onomasticon terms. To enhance a meeting note, your
  notes and the transcript are sent the same way. Long imported recordings are uploaded to Gemini's file storage with
  your key and deleted when the transcript is done (Google deletes such files after 48 hours in any case). On
  Gemini's free tier Google may use what you send to improve its products; use the paid tier for confidential
  meetings. You can have transcripts and their recordings moved to the Trash after a set time.
- **Meeting prep and people pages** (Prodromos, Prosopon) are built on your computer from your own notes and calendar.
  A prep note is written by Gemini only when you ask, from your previous meeting notes with those participants
  (never locked or Crypta notes). Participant names and email addresses come from your calendar and stay in your notes.
- **Voice typing** (Grapheus, desktop app) records only between two presses of your shortcut. The audio is sent to
  Gemini with your key and not stored; the text is put on your clipboard and, if you allow it, pasted into the app you
  are using (macOS asks for Accessibility permission). Recent dictations are kept only on your computer if you turn
  that on (7 days, at most 20).

## Other connections

- Nularche checks GitHub for new versions of the app. This request contains no personal data.
- YouTube videos you embed in a note are loaded from YouTube's privacy-enhanced domain when you view the note.
  YouTube requires the page's origin (for example `nularche.verseofac.com`, or `127.0.0.1` in the desktop app) as the
  referrer before it plays an embedded video; only the player receives it, and nothing else on the page is sent.
  "Draft notes from the video" sends the video's link to Gemini with your own key.
- **Reminders** are kept in your Origin (`.nularche/reminders.json`) and travel only with your own Google Drive sync.
  If you turn on Apple Reminders sync on a Mac, Nularche reads and writes only its own "Nularche" list in Reminders on
  your computer (Apple then syncs it through your iCloud account). Notifications are shown by your system or browser.

## Children

Nularche is not directed at children under 13 and does not knowingly collect their data. Nularche does not
collect anyone's data.

## Changes and contact

Changes to this policy are published in this file, with the date at the top. Questions: verseofac@gmail.com.

/** @file Shares offline account, AI and retention disclosures between sign-in and Settings. */

import { Linking, Text, View } from 'react-native';
import { Button } from './components';
import { PictureCredits } from './PicturePreferences';
import { styles } from './theme';

/** Explain current data flows locally. Settings also offers external policy and license links. */
export function PrivacyPolicy({ showLinks = true }: { showLinks?: boolean }) {
  const sections = [
    ['Your account', 'Little Say uses Google’s Firebase Authentication to sign you in with email and password or Google. Little Say uses your account ID, email address, verification status and sign-in methods to manage access to your boards and backups.'],
    ['On this device', 'Boards, explicitly saved creation drafts, personal photos, downloaded pictures and saved speech are stored on this device for offline use. Saved drafts include your prompt and conversation. Uninstalling the app or clearing its storage removes these local copies. Browsers may also remove data when storage is low.'],
    ['Automatic account backup', 'When you sign in with a verified email, your boards, personal photos, illustrations and saved speech automatically back up and sync across devices. Little Say’s service can read these backups. Device preferences and unfinished creation drafts stay on each device.'],
    ['Shared devices', 'Signing out stops sync and keeps downloaded copies on this device. Signing in with a different account replaces the previous account’s local boards, drafts and media. Unsynced changes can be lost.'],
    ['AI processing', 'When you send a message, Little Say shares your prompt, recent conversation, board text and language choices with OpenAI. Translations and AI speech can send words and languages automatically. Picture matching and generation can send card descriptions and library or generated images. Avoid names and sensitive details in prompts and cards. Little Say stores AI requests and results to process your jobs.'],
    ['Photos and dictation', 'Little Say never sends personal photo images to OpenAI. Words on photo cards can still be used for AI speech and translation. Little Say does not record your microphone. Your device or keyboard provider handles dictation.'],
    ['Shared content', 'Little Say can reuse generated speech across accounts for matching words, language and voice. Shared audio, public library images and approved generic pictures can remain available after you delete your account.'],
    ['Account deletion', 'In Settings, choose Delete account and confirm your identity. Access to backups stops when your request is accepted. Little Say removes your login, private backup, AI jobs and private pictures during cleanup. Deleted cloud media can be recovered for seven days. Little Say retains an account identifier to prevent accidental reactivation. Downloaded copies remain on your devices.'],
  ];
  return <View style={{ gap: 24 }}>{sections.map(([title, text]) => <View key={title} style={{ gap: 8 }}><Text accessibilityRole="header" style={styles.title}>{title}</Text><Text style={styles.body}>{text}</Text></View>)}
    {showLinks && <><PictureCredits /><Button kind="ghost" onPress={() => void Linking.openURL('https://developers.openai.com/api/docs/guides/your-data')}>OpenAI data policy</Button></>}
  </View>;
}

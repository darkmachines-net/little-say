/** @file Switches the tile editor between original words and board translations. */

import { Platform, Pressable, Text, View } from 'react-native';
import { canonicalLanguage, languageName } from '@little-say/core';
import { styles, theme } from './theme';

/** Select a translation for this edit. A null selection shows the original words. */
export function EditingLanguages({ languages, selected, onChange }: { languages: string[]; selected: string | null; onChange: (language: string | null) => void }) {
  const choices = [{ language: null, label: 'Original words' }, ...languages.map(language => ({ language, label: languageName(language) }))];
  return <View style={{ gap: 8 }}><Text style={styles.label}>Editing language</Text><View style={[styles.wrap, { gap: 8 }]}>{choices.map(({ language, label }) => {
    const active = language === null ? selected === null : Boolean(selected && canonicalLanguage(selected) === canonicalLanguage(language));
    // Web toggle buttons expose pressed state; native accessibility uses selected state.
    const webState = Platform.OS === 'web' ? { 'aria-pressed': active } : {};
    return <Pressable {...webState} key={language ?? 'original'} accessibilityRole="button" accessibilityLabel={language ? `Edit in ${label}` : label} accessibilityState={{ selected: active }} onPress={() => onChange(language)} style={{ minHeight: 44, padding: 12, borderRadius: 14, justifyContent: 'center', backgroundColor: active ? theme.accent : theme.accentSoft }}><Text style={{ color: active ? 'white' : theme.accent, fontWeight: '700' }}>{label}</Text></Pressable>;
  })}</View></View>;
}

/** @file Offers single-select language shortcuts alongside the tile editor's language tag field. */

import { useState } from 'react';
import { View } from 'react-native';
import { canonicalLanguage, languageName, languageSchema, languages } from '@little-say/core';
import { Button } from './components';
import { styles } from './theme';

/** Prioritize profile languages and the current valid tag while the user edits the original language. */
export function LanguageChoices({ selected, preferred, onChoose }: {
  selected: string; preferred: string[]; onChoose: (tag: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const current = languageSchema.safeParse(selected).success ? canonicalLanguage(selected) : undefined;
  const choices = new Set(preferred.map(canonicalLanguage));
  if (current) choices.add(current);
  if (expanded) for (const language of languages) choices.add(canonicalLanguage(language.tag));
  return <View style={{ gap: 10 }}>
    <View style={[styles.row, { flexWrap: 'wrap' }]}>{Array.from(choices, tag =>
      <Button key={tag} compact kind={tag === current ? 'primary' : 'secondary'} accessibilityLabel={`Choose tile language ${languageName(tag)}`} onPress={() => onChoose(tag)}>{languageName(tag)}</Button>
    )}</View>
    <Button kind="ghost" onPress={() => setExpanded(value => !value)}>{expanded ? 'Fewer languages' : 'More languages'}</Button>
  </View>;
}

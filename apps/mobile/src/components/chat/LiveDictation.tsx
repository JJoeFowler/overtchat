import { StyleSheet, Text } from "react-native";
import { useTheme } from "@/lib/theme";

/**
 * How many characters are shown at most. The newest words are the ones to
 * check, and a long text would push the message box off the screen.
 */
const SHOWN = 240;

/**
 * The words of a recording while it is made, above the message box. They go
 * into the field when it ends, so they are only shown and can't be edited here.
 *
 * A text longer than `SHOWN` loses its beginning, cut at a space so that no
 * word is shown in half, with "…" in front. A long text without any space in
 * the last `SHOWN` characters is shown whole.
 *
 * @param text - Everything said so far, from `useDictation`. Nothing is drawn
 *   while it is empty.
 */
export function LiveDictation({ text }: { text: string }) {
  const { colors, fonts } = useTheme();
  if (!text) return null;
  const start = text.length > SHOWN ? text.indexOf(" ", text.length - SHOWN) + 1 : 0;
  return (
    <Text style={[styles.text, { color: colors.mutedForeground, fontFamily: fonts.sansRegular }]}>
      {start > 0 ? `… ${text.slice(start)}` : text}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 15, lineHeight: 21, paddingHorizontal: 14, paddingTop: 8 },
});

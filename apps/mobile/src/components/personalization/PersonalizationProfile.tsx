import { useTranslation } from "react-i18next";
import {
  ABOUT_MAX_LENGTH,
  IMAGE_MAX_SIDE_LIMIT,
  IMAGE_MAX_SIDE_MINIMUM,
  MEMORY_LIMIT_MAXIMUM,
  MEMORY_LIMIT_MINIMUM,
  MINIMUM_REPLY_WORDS_LIMIT,
  OCCUPATION_MAX_LENGTH,
  PREFERRED_NAME_MAX_LENGTH,
  type Personalization,
} from "@overtchat/shared";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useUpdatePersonalization } from "@/lib/queries/personalization";
import { useTheme } from "@/lib/theme";
import { toastSuccess } from "@/lib/toast";
import { noteErrorKind } from "@/lib/noteFailures";
import {
  PersonalizationDivider,
  PersonalizationSection,
} from "./PersonalizationSection";

/**
 * What the person tells the model about themselves, and four settings that
 * shape what a model gets: the shortest reply worth asking for, the room for
 * this profile and the memories, the largest side of a photo, and whether
 * photos are sent in full.
 *
 * Everything is edited here and saved together with one button, which works
 * only when something differs from what is saved. The caller gives the
 * component a new key when the saved values change, so the fields always start
 * from them.
 *
 * **Older servers** don't know the four settings and don't send them. Then
 * their fields are missing, and nothing is sent back for them. This is why they
 * are read as possibly undefined, although the type says otherwise.
 *
 * **Numbers** are kept as text, so that a field can be empty while typing.
 * Everything but digits is dropped, and a number above the maximum becomes the
 * maximum at once. The minimum is applied only when saving, because a person
 * who wants to type 1536 passes through 1 and 15. An empty field means "leave
 * it as it is", and shows the saved number in grey.
 *
 * A failed save is noted without the person's data and shown above the button.
 *
 * @param personalization - The saved values.
 */
export function PersonalizationProfile({
  personalization,
}: {
  personalization: Personalization;
}) {
  const { colors, radii, fonts } = useTheme();
  const { t } = useTranslation();
  const updatePersonalization = useUpdatePersonalization();
  const [enabled, setEnabled] = useState(personalization.enabled);
  const [preferredName, setPreferredName] = useState(
    personalization.preferredName ?? "",
  );
  const [occupation, setOccupation] = useState(
    personalization.occupation ?? "",
  );
  const [about, setAbout] = useState(personalization.about ?? "");
  // A server from before this setting does not send it.
  const savedMinimum = personalization.minimumReplyWords as number | undefined;
  const [minimumReplyWords, setMinimumReplyWords] = useState(
    String(savedMinimum ?? ""),
  );
  // Neither does it send these three.
  const savedMaxSide = personalization.imageMaxSide as number | undefined;
  const savedSendFull = personalization.sendFullImages as boolean | undefined;
  const [imageMaxSide, setImageMaxSide] = useState(String(savedMaxSide ?? ""));
  const [sendFullImages, setSendFullImages] = useState(savedSendFull);
  const savedMemory = personalization.memoryLimit as number | undefined;
  const [memoryLimit, setMemoryLimit] = useState(String(savedMemory ?? ""));
  const [error, setError] = useState("");

  const newMinimum =
    minimumReplyWords === "" ? savedMinimum : Number(minimumReplyWords);
  const newMaxSide =
    imageMaxSide === ""
      ? savedMaxSide
      : Math.max(Number(imageMaxSide), IMAGE_MAX_SIDE_MINIMUM);
  const newMemory =
    memoryLimit === ""
      ? savedMemory
      : Math.max(Number(memoryLimit), MEMORY_LIMIT_MINIMUM);
  const changed =
    enabled !== personalization.enabled ||
    preferredName.trim() !== (personalization.preferredName ?? "") ||
    occupation.trim() !== (personalization.occupation ?? "") ||
    about.trim() !== (personalization.about ?? "") ||
    newMinimum !== savedMinimum ||
    newMaxSide !== savedMaxSide ||
    newMemory !== savedMemory ||
    sendFullImages !== savedSendFull;

  /**
   * Saves everything in one request and says so. The server gets all fields and
   * not only the changed ones; one that this server doesn't know is undefined,
   * and so is left out of the request.
   */
  async function save() {
    setError("");
    try {
      await updatePersonalization.mutateAsync({
        enabled,
        preferredName,
        occupation,
        about,
        minimumReplyWords: newMinimum,
        imageMaxSide: newMaxSide,
        sendFullImages,
        memoryLimit: newMemory,
      });
      toastSuccess(t("personalization.profile.savedToast"));
    } catch (cause) {
      noteErrorKind("personalization", "could not save the profile", cause);
      setError(
        cause instanceof Error
          ? cause.message
          : t("personalization.mobile.profile.saveError"),
      );
    }
  }

  return (
    <PersonalizationSection
      title={t("personalization.profile.title")}
      description={t("personalization.mobile.profile.description")}
    >
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Text
            style={[
              styles.rowLabel,
              { color: colors.foreground, fontFamily: fonts.sansRegular },
            ]}
          >
            {t("personalization.profile.enabled.title")}
          </Text>
          <Text
            style={[
              styles.rowSub,
              {
                color: colors.mutedForeground,
                fontFamily: fonts.sansRegular,
              },
            ]}
          >
            {t("personalization.mobile.profile.enabledDescription")}
          </Text>
        </View>
        <Switch
          accessibilityLabel={t("personalization.profile.enabled.title")}
          value={enabled}
          onValueChange={(next) => {
            setEnabled(next);
            setError("");
          }}
          trackColor={{ true: colors.primary, false: colors.border }}
          thumbColor={colors.background}
        />
      </View>
      <PersonalizationDivider />
      <ProfileField
        label={t("personalization.profile.preferredName.title")}
        description={t("personalization.profile.preferredName.description")}
        value={preferredName}
        onChangeText={(next) => {
          setPreferredName(next);
          setError("");
        }}
        maxLength={PREFERRED_NAME_MAX_LENGTH}
        placeholder={t("personalization.profile.optionalPlaceholder")}
      />
      <PersonalizationDivider />
      <ProfileField
        label={t("personalization.profile.occupation.title")}
        value={occupation}
        onChangeText={(next) => {
          setOccupation(next);
          setError("");
        }}
        maxLength={OCCUPATION_MAX_LENGTH}
        placeholder={t("personalization.profile.optionalPlaceholder")}
      />
      <PersonalizationDivider />
      <ProfileField
        label={t("personalization.profile.about.title")}
        description={t("personalization.profile.about.description")}
        value={about}
        onChangeText={(next) => {
          setAbout(next);
          setError("");
        }}
        maxLength={ABOUT_MAX_LENGTH}
        placeholder={t("personalization.profile.optionalPlaceholder")}
        multiline
      />
      {savedMinimum !== undefined ? (
        <>
          <PersonalizationDivider />
          <ProfileField
            label={t("personalization.profile.minimumReplyWords.title")}
            description={t(
              "personalization.profile.minimumReplyWords.description",
            )}
            value={minimumReplyWords}
            onChangeText={(next) => {
              const digits = next.replace(/\D/g, "");
              setMinimumReplyWords(
                digits &&
                  String(Math.min(Number(digits), MINIMUM_REPLY_WORDS_LIMIT)),
              );
              setError("");
            }}
            maxLength={String(MINIMUM_REPLY_WORDS_LIMIT).length}
            placeholder={String(savedMinimum)}
            numeric
          />
        </>
      ) : null}
      {savedMemory !== undefined ? (
        <>
          <PersonalizationDivider />
          <ProfileField
            label={t("personalization.profile.memoryLimit.title")}
            description={t("personalization.profile.memoryLimit.description")}
            value={memoryLimit}
            onChangeText={(next) => {
              const digits = next.replace(/\D/g, "");
              setMemoryLimit(
                digits && String(Math.min(Number(digits), MEMORY_LIMIT_MAXIMUM)),
              );
              setError("");
            }}
            maxLength={String(MEMORY_LIMIT_MAXIMUM).length}
            placeholder={String(savedMemory)}
            numeric
          />
        </>
      ) : null}
      {savedMaxSide !== undefined ? (
        <>
          <PersonalizationDivider />
          <ProfileField
            label={t("personalization.profile.imageMaxSide.title")}
            description={t("personalization.profile.imageMaxSide.description")}
            value={imageMaxSide}
            onChangeText={(next) => {
              const digits = next.replace(/\D/g, "");
              setImageMaxSide(
                digits && String(Math.min(Number(digits), IMAGE_MAX_SIDE_LIMIT)),
              );
              setError("");
            }}
            maxLength={String(IMAGE_MAX_SIDE_LIMIT).length}
            placeholder={String(savedMaxSide)}
            numeric
          />
          <PersonalizationDivider />
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text
                style={[
                  styles.rowLabel,
                  { color: colors.foreground, fontFamily: fonts.sansRegular },
                ]}
              >
                {t("personalization.profile.sendFullImages.title")}
              </Text>
              <Text
                style={[
                  styles.rowSub,
                  {
                    color: colors.mutedForeground,
                    fontFamily: fonts.sansRegular,
                  },
                ]}
              >
                {t("personalization.profile.sendFullImages.description")}
              </Text>
            </View>
            <Switch
              accessibilityLabel={t(
                "personalization.profile.sendFullImages.title",
              )}
              value={sendFullImages}
              onValueChange={(next) => {
                setSendFullImages(next);
                setError("");
              }}
              trackColor={{ true: colors.primary, false: colors.border }}
              thumbColor={colors.background}
            />
          </View>
        </>
      ) : null}
      {error ? (
        <>
          <PersonalizationDivider />
          <Text
            accessibilityRole="alert"
            style={[
              styles.inlineError,
              { color: colors.destructive, fontFamily: fonts.sansRegular },
            ]}
          >
            {error}
          </Text>
        </>
      ) : null}
      <PersonalizationDivider />
      <View style={styles.actionsRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("personalization.mobile.profile.saveLabel")}
          disabled={!changed || updatePersonalization.isPending}
          onPress={() => void save()}
          style={({ pressed }) => [
            styles.primaryButton,
            {
              backgroundColor: colors.primary,
              borderRadius: radii.md,
              opacity:
                !changed || updatePersonalization.isPending
                  ? 0.4
                  : pressed
                    ? 0.85
                    : 1,
            },
          ]}
        >
          {updatePersonalization.isPending ? (
            <ActivityIndicator color={colors.primaryForeground} size="small" />
          ) : (
            <Text
              style={[
                styles.buttonText,
                {
                  color: colors.primaryForeground,
                  fontFamily: fonts.sansSemiBold,
                },
              ]}
            >
              {t("common.actions.save")}
            </Text>
          )}
        </Pressable>
      </View>
    </PersonalizationSection>
  );
}

/**
 * One text field with its label and, if needed, a sentence that explains it.
 *
 * @param value - The text, also for a number.
 * @param maxLength - The most characters that can be typed.
 * @param placeholder - Shown in grey while the field is empty.
 * @param numeric - Whether the phone shows only digits to type. Pasted text can
 *   still have others, so the caller has to clean it.
 */
function ProfileField({
  label,
  description,
  value,
  onChangeText,
  maxLength,
  placeholder,
  multiline = false,
  numeric = false,
}: {
  label: string;
  description?: string;
  value: string;
  onChangeText: (value: string) => void;
  maxLength: number;
  placeholder: string;
  multiline?: boolean;
  numeric?: boolean;
}) {
  const { colors, radii, fonts } = useTheme();
  return (
    <View style={styles.fieldRow}>
      <View style={styles.fieldHeader}>
        <Text
          style={[
            styles.rowLabel,
            { color: colors.foreground, fontFamily: fonts.sansRegular },
          ]}
        >
          {label}
        </Text>
        {description ? (
          <Text
            style={[
              styles.rowSub,
              {
                color: colors.mutedForeground,
                fontFamily: fonts.sansRegular,
              },
            ]}
          >
            {description}
          </Text>
        ) : null}
      </View>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        maxLength={maxLength}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        multiline={multiline}
        keyboardType={numeric ? "number-pad" : "default"}
        textAlignVertical={multiline ? "top" : "center"}
        style={[
          multiline ? styles.multilineInput : styles.input,
          {
            color: colors.foreground,
            backgroundColor: colors.muted,
            borderColor: colors.border,
            borderRadius: radii.md,
            fontFamily: fonts.sansRegular,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
  },
  rowText: { flex: 1, gap: 3 },
  rowLabel: { fontSize: 15 },
  rowSub: { fontSize: 12, lineHeight: 17 },
  fieldRow: { gap: 8, paddingHorizontal: 14, paddingVertical: 13 },
  fieldHeader: { gap: 3 },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  multilineInput: {
    minHeight: 112,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 15,
    lineHeight: 21,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  inlineError: { fontSize: 12, lineHeight: 17, padding: 14 },
  actionsRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    padding: 12,
  },
  primaryButton: {
    minWidth: 96,
    minHeight: 42,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  buttonText: { fontSize: 14 },
});

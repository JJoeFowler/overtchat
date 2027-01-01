import type { Translation } from "../../catalog";

export const personalization: Translation["personalization"] = {
  title: "Personnalisation",
  description:
    "Parlez de vous à OvertChat et gérez ce qu’il retient entre les chats.",
  loading: "Chargement de la personnalisation…",
  loadError: "Impossible de charger la personnalisation.",
  profile: {
    title: "À propos de vous",
    description:
      "Ces champs ne peuvent être modifiés qu’ici. Les champs vides ne sont pas ajoutés au contexte du modèle.",
    enabled: {
      title: "Utiliser la personnalisation",
      description:
        "Incluez votre profil et vos souvenirs enregistrés dans les chats, et autorisez les modèles à gérer la mémoire lorsqu’on le leur demande. Les chats temporaires n’utilisent jamais la personnalisation.",
    },
    preferredName: {
      title: "Nom d’usage",
      description: "Comment souhaitez-vous qu’OvertChat vous appelle ?",
    },
    occupation: {
      title: "Profession",
    },
    about: {
      title: "En savoir plus sur vous",
      description:
        "Centres d’intérêt, valeurs ou préférences à garder en tête.",
    },
    minimumReplyWords: {
      title: "Longueur minimale des réponses",
      description:
        "Nombre approximatif de mots qu’une réponse devrait au moins contenir quand il y a assez à dire, y compris à l’oral. Mettez 0 pour laisser le modèle décider.",
    },
    memoryLimit: {
      title: "Taille de la mémoire",
      description:
        "Place dont disposent ensemble votre profil et les souvenirs, en caractères (environ 6 par mot). Tout est envoyé avec chaque message : une mémoire plus grande coûte donc un peu plus à chaque fois.",
    },
    imageMaxSide: {
      title: "Taille maximale des photos",
      description:
        "Plus grand côté, en pixels, de la copie d’une photo que reçoit le modèle. Les photos plus grandes sont réduites, ce qui coûte moins cher, et l’original est conservé. S’applique aux photos ajoutées à partir de maintenant.",
    },
    sendFullImages: {
      title: "Envoyer les photos en taille réelle",
      description:
        "Pour les tout petits détails. Une photo de téléphone peut alors coûter plusieurs fois plus cher.",
    },
    optionalPlaceholder: "Facultatif",
    savedToast: "Personnalisation enregistrée",
    saveError: "Impossible d’enregistrer la personnalisation.",
  },
  memories: {
    title: "Souvenirs enregistrés",
    description:
      "Les modèles peuvent ajouter, mettre à jour ou supprimer ces entrées lorsque vous leur demandez explicitement de se souvenir ou d’oublier quelque chose. Votre profil et vos souvenirs partagent un budget de contexte de 4 Kio.",
    usageTooltip:
      "{{bytes}} sur {{limit}} octets de contexte, profil compris · {{entries}} souvenirs sur {{entryLimit}}",
    usageBadge: "{{percent}} % utilisés",
    clearedToast: "Souvenirs effacés",
    add: "Ajouter un souvenir",
    searchPlaceholder: "Rechercher des souvenirs",
    emptyTitle: "Rien n’est encore mémorisé",
    emptyDescription:
      "Demandez à OvertChat de retenir quelque chose ou ajoutez-le manuellement.",
    noMatches: "Aucun souvenir ne correspond à <query>{{query}}</query>.",
    updated: "Mis à jour le {{date}}",
    editAriaLabel: "Modifier {{key}}",
    editTitle: "Modifier le souvenir",
    dialog: {
      description:
        "Les souvenirs enregistrés sont inclus dans les futurs chats lorsque la personnalisation est activée.",
      valueLabel: "De quoi OvertChat doit-il se souvenir ?",
      valueAriaLabel: "Valeur du souvenir",
      valuePlaceholder: "Préférer des réponses concises.",
      keyLabel: "Libellé",
      keyAriaLabel: "Clé du souvenir",
      keyHint:
        "Sert à mettre à jour ce souvenir plus tard. Commencez par une lettre et utilisez des lettres minuscules, des chiffres ou des traits de soulignement.",
      updatedToast: "Souvenir mis à jour",
      addedToast: "Souvenir ajouté",
      updateError: "Impossible de mettre à jour le souvenir.",
      addError: "Impossible d’ajouter le souvenir.",
    },
    deleteDialog: {
      ariaLabel: "Supprimer {{key}}",
      buttonTitle: "Supprimer le souvenir",
      title: "Supprimer ce souvenir ?",
      description: "OvertChat ne l’inclura plus dans les futurs chats.",
      deletedToast: "Souvenir supprimé",
      error: "Impossible de supprimer le souvenir.",
    },
    clearDialog: {
      trigger: "Tout effacer",
      title: "Effacer tous les souvenirs ?",
      description:
        "Cette action supprime définitivement tous les souvenirs enregistrés. Vos champs de profil ne sont pas concernés.",
      clearing: "Suppression…",
      error: "Impossible d’effacer les souvenirs.",
    },
    searchLabel: "Rechercher des souvenirs",
  },
  mobile: {
    openOnWeb: "Ouvrir sur le web",
    profile: {
      description:
        "Les champs vides ne sont pas ajoutés au contexte du modèle.",
      enabledDescription:
        "Incluez votre profil et vos souvenirs dans les chats, et autorisez les modèles à gérer la mémoire lorsqu’on le leur demande. Les chats temporaires ne l’utilisent jamais.",
      saveError: "Impossible d’enregistrer la personnalisation.",
      saveLabel: "Enregistrer la personnalisation",
    },
    memories: {
      description:
        "Les modèles peuvent modifier ces entrées lorsque vous leur demandez explicitement de se souvenir ou d’oublier quelque chose. Votre profil et vos souvenirs partagent un budget de contexte de 4 Kio.",
      deleteError: "Impossible de supprimer le souvenir",
      clearError: "Impossible d’effacer les souvenirs",
      usageAccessibility:
        "{{percent}} % utilisés, {{bytes}} sur {{limit}} octets de contexte, {{entries}} souvenirs sur {{entryLimit}}",
      usageDetail:
        "{{bytes}} sur {{limit}} octets · {{entries}} souvenirs sur {{entryLimit}}",
      clearAllLabel: "Effacer tous les souvenirs",
      noMatches: "Aucun souvenir ne correspond à « {{query}} ».",
      saveError: "Impossible d’enregistrer le souvenir.",
      keyHint:
        "Commencez par une lettre et utilisez des lettres minuscules, des chiffres ou des traits de soulignement.",
    },
  },
};

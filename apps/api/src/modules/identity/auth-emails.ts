import type { Locale } from "@hv/contracts";
import type { OutgoingEmail } from "@hv/integrations";

function linkHtml(title: string, intro: string, buttonLabel: string, url: string, footer: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<!doctype html><html lang="de"><body style="font-family:system-ui,-apple-system,sans-serif;background:#f6f7f9;padding:24px;color:#13294b;">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px;">
  <h1 style="font-size:20px;margin:0 0 12px;">${esc(title)}</h1>
  <p style="line-height:1.5;margin:0 0 20px;">${esc(intro)}</p>
  <p style="margin:0 0 20px;"><a href="${esc(url)}" style="display:inline-block;background:#009bc2;color:#fff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:8px;">${esc(buttonLabel)}</a></p>
  <p style="font-size:12px;color:#64748b;word-break:break-all;margin:0 0 16px;">${esc(url)}</p>
  <p style="font-size:12px;color:#64748b;margin:0;">${esc(footer)}</p>
</div></body></html>`;
}

export function verificationEmail(to: string, locale: Locale, url: string): OutgoingEmail {
  const copy = {
    de: {
      subject: "Bitte bestätigen Sie Ihre E-Mail-Adresse",
      title: "E-Mail-Adresse bestätigen",
      intro: "Vielen Dank für Ihre Registrierung bei UnitWerk. Bitte bestätigen Sie Ihre E-Mail-Adresse über den folgenden Link (24 Stunden gültig):",
      button: "E-Mail-Adresse bestätigen",
      footer: "Falls Sie sich nicht registriert haben, können Sie diese Nachricht ignorieren.",
    },
    fr: {
      subject: "Veuillez confirmer votre adresse e-mail",
      title: "Confirmer votre adresse e-mail",
      intro: "Merci pour votre inscription sur UnitWerk. Veuillez confirmer votre adresse e-mail via le lien ci-dessous (valable 24 heures) :",
      button: "Confirmer l'adresse",
      footer: "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
    },
    es: {
      subject: "Por favor confirme su correo electrónico",
      title: "Confirmar correo electrónico",
      intro: "Gracias por registrarse en UnitWerk. Confirme su dirección de correo mediante el siguiente enlace (válido durante 24 horas):",
      button: "Confirmar correo",
      footer: "Si no realizó esta solicitud, puede ignorar este mensaje.",
    },
  }[locale];
  return {
    to,
    subject: copy.subject,
    text: `${copy.intro}\n\n${url}\n\n${copy.footer}`,
    html: linkHtml(copy.title, copy.intro, copy.button, url, copy.footer),
  };
}

export function emailChangeEmail(to: string, locale: Locale, url: string): OutgoingEmail {
  const copy = {
    de: {
      subject: "Neue E-Mail-Adresse bestätigen",
      title: "E-Mail-Änderung bestätigen",
      intro: "Sie haben eine Änderung Ihrer Login-E-Mail-Adresse angefordert. Bitte bestätigen Sie die neue Adresse über diesen Link (24 Stunden gültig):",
      button: "Neue Adresse bestätigen",
      footer: "Falls Sie diese Änderung nicht angefordert haben, ignorieren Sie diese Nachricht – Ihre bisherige Adresse bleibt aktiv.",
    },
    fr: {
      subject: "Confirmer votre nouvelle adresse e-mail",
      title: "Confirmer le changement d'e-mail",
      intro: "Vous avez demandé à modifier votre adresse e-mail de connexion. Confirmez la nouvelle adresse via ce lien (valable 24 heures) :",
      button: "Confirmer la nouvelle adresse",
      footer: "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
    },
    es: {
      subject: "Confirme su nuevo correo electrónico",
      title: "Confirmar cambio de correo",
      intro: "Ha solicitado cambiar su correo de inicio de sesión. Confirme la nueva dirección con este enlace (válido durante 24 horas):",
      button: "Confirmar nueva dirección",
      footer: "Si no solicitó este cambio, ignore este mensaje.",
    },
  }[locale];
  return {
    to,
    subject: copy.subject,
    text: `${copy.intro}\n\n${url}\n\n${copy.footer}`,
    html: linkHtml(copy.title, copy.intro, copy.button, url, copy.footer),
  };
}

export function passwordResetEmail(to: string, locale: Locale, url: string): OutgoingEmail {
  const copy = {
    de: {
      subject: "Passwort zurücksetzen",
      title: "Passwort zurücksetzen",
      intro: "Für Ihr UnitWerk-Konto wurde ein Zurücksetzen des Passworts angefordert. Der Link ist 1 Stunde gültig:",
      button: "Neues Passwort festlegen",
      footer: "Falls Sie diese Anfrage nicht gestellt haben, können Sie diese Nachricht ignorieren. Ihr Passwort bleibt unverändert.",
    },
    fr: {
      subject: "Réinitialiser votre mot de passe",
      title: "Réinitialiser le mot de passe",
      intro: "Une réinitialisation du mot de passe a été demandée pour votre compte UnitWerk. Ce lien est valable 1 heure :",
      button: "Définir un nouveau mot de passe",
      footer: "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
    },
    es: {
      subject: "Restablecer contraseña",
      title: "Restablecer contraseña",
      intro: "Se ha solicitado restablecer la contraseña de su cuenta UnitWerk. Este enlace es válido durante 1 hora:",
      button: "Establecer nueva contraseña",
      footer: "Si no realizó esta solicitud, ignore este mensaje.",
    },
  }[locale];
  return {
    to,
    subject: copy.subject,
    text: `${copy.intro}\n\n${url}\n\n${copy.footer}`,
    html: linkHtml(copy.title, copy.intro, copy.button, url, copy.footer),
  };
}

export function existingAccountEmail(to: string, locale: Locale, loginUrl: string, resetUrl: string): OutgoingEmail {
  const copy = {
    de: {
      subject: "Ihr UnitWerk-Konto existiert bereits",
      title: "Registrierungsversuch mit Ihrer E-Mail-Adresse",
      intro: `Jemand hat versucht, sich mit dieser E-Mail-Adresse neu zu registrieren. Falls Sie das waren, melden Sie sich direkt an (${loginUrl}) oder setzen Sie Ihr Passwort zurück:`,
      button: "Passwort zurücksetzen",
      footer: "Falls Sie das nicht waren, können Sie diese Nachricht ignorieren. Ihr Konto bleibt unverändert.",
    },
    fr: {
      subject: "Votre compte UnitWerk existe déjà",
      title: "Tentative d'inscription avec votre e-mail",
      intro: `Quelqu'un a tenté de créer un compte avec cette adresse. Si c'était vous, connectez-vous (${loginUrl}) ou réinitialisez votre mot de passe :`,
      button: "Réinitialiser le mot de passe",
      footer: "Si ce n'était pas vous, ignorez ce message.",
    },
    es: {
      subject: "Su cuenta UnitWerk ya existe",
      title: "Intento de registro con su correo",
      intro: `Alguien intentó registrarse con esta dirección. Si fue usted, inicie sesión (${loginUrl}) o restablezca su contraseña:`,
      button: "Restablecer contraseña",
      footer: "Si no fue usted, ignore este mensaje.",
    },
  }[locale];
  return {
    to,
    subject: copy.subject,
    text: `${copy.intro}\n\n${resetUrl}\n\n${copy.footer}`,
    html: linkHtml(copy.title, copy.intro, copy.button, resetUrl, copy.footer),
  };
}

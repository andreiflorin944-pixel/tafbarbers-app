import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { Alert, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { api, usingMock } from "@/api";
import { ApiError, type LegalSignature } from "@/api/client";
import { LegalSign } from "@/components/LegalSign";
import { SocialLogin, type SocialResult } from "@/components/SocialLogin";
import {
  PASSWORD_MIN,
  PasswordInput,
  PasswordLogin,
} from "@/components/PasswordLogin";
import { StaffLoginForm } from "@/components/StaffLoginForm";
import { useCaptcha } from "@/components/Captcha";
import { Button, Segmented, styles } from "@/components/ui";
import { useT } from "@/i18n";
import { parseBirth } from "@/lib/dates";
import { errorMessage } from "@/lib/errors";
import { useApp } from "@/state/AppState";
import { colors, radius, space } from "@/theme";
import { clearQr, pendingQr } from "@/lib/campaign";

type Mode = "login" | "register";

/**
 * Intrare în cont și cont nou, pe două taburi clare. Intrarea: telefon sau e-mail și parola (plus „Am uitat parola”).
 * Contul nou: nume, telefon, e-mail, ziua de naștere, parola aleasă și (opțional) codul de recomandare de la un prieten;
 * e-mailul (sau telefonul) se confirmă o singură dată, cu un cod.
 */
export function PhoneLogin({
  submitTitle,
  onDone,
  initialRef,
  initialMode,
  allowStaff,
}: {
  submitTitle?: string;
  onDone: (token: string) => void | Promise<void>;
  initialRef?: string;
  initialMode?: Mode;
  /** Pe ecranul de intrare: alegerea „Cont client” / „Cont frizer” (frizerul intră în modul echipei). */
  allowStaff?: boolean;
}) {
  const { signIn, business } = useApp();
  const { lang, t } = useT();
  const [mode, setMode] = useState<Mode>(
    initialMode ?? (initialRef ? "register" : "login"),
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [phoneSent, setPhoneSent] = useState<string | null>(null);
  const [birth, setBirth] = useState("");
  const [ref, setRef] = useState(initialRef?.toUpperCase() ?? "");
  // Ecranul de intrare poate rămâne deschis când vine alt link de recomandare (ex. /r/COD2 după /r/COD1):
  // codul din link îl înlocuiește pe cel vechi, altfel contul nou s-ar lega de cine a trimis primul link.
  useEffect(() => {
    if (initialRef) {
      setRef(initialRef.toUpperCase());
      setMode("register");
    }
  }, [initialRef]);
  const [devCode, setDevCode] = useState<string | undefined>();
  // Termenii și politica se semnează în fereastra lor (derulare până jos, bifă, numele ca semnătură); `accepted` = semnat.
  const [signed, setSigned] = useState<LegalSignature | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const accepted = !!signed;
  // Bifa de oferte pornește nebifată: un acord bifat dinainte nu e valabil (GDPR, considerentul 32).
  const [marketing, setMarketing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Prima logare cu Apple / Google: tichetul până completăm contul cu telefonul. `needCode`: numărul trebuie confirmat cu cod.
  const [social, setSocial] = useState<{
    ticket: string;
    email: string | null;
  } | null>(null);
  const [needCode, setNeedCode] = useState(false);

  const [password, setPassword] = useState("");
  const [asStaff, setAsStaff] = useState(false);
  // Intrarea cu cod (pe e-mailul contului sau prin SMS) în loc de parolă: pentru clienții fără parolă (ex. aduși din panou)
  // sau al căror e-mail din cont nu mai e la îndemână. Codul prin SMS dovedește numărul.
  const [codeLogin, setCodeLogin] = useState(false);
  // Verificarea „nu sunt robot” înainte de trimiterea codului (doar cât e pornită din panou).
  const captcha = useCaptcha();

  const register = mode === "register";
  // Intrarea e implicit cu parolă; cu cod când clientul alege asta sau când leagă un cont Apple / Google de un cont existent.
  const passwordMode = !register && !social && !codeLogin;
  const cleanPhone = phone.replace(/[\s\-().]/g, "");
  const cleanEmail = email.trim().toLowerCase();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);
  // Data nașterii e opțională (doar pentru surpriza de ziua clientului); dacă e scrisă, trebuie să fie validă.
  const birthOk = !birth.trim() || !!parseBirth(birth);
  const phoneOk = /^\+?\d{9,15}$/.test(cleanPhone);
  const nameOk = name.trim().length >= 2;
  // Parola se alege la contul nou (nu și la cel din Apple / Google, care intră cu Apple / Google).
  const passwordOk = !!social || password.length >= PASSWORD_MIN;
  const canSend = register
    ? phoneOk && nameOk && emailOk && birthOk && accepted && passwordOk
    : phoneOk;

  const switchMode = (m: Mode) => {
    setMode(m);
    setCodeLogin(false);
    setError(null);
    setNotice(null);
  };

  const chooseCode = (on: boolean) => {
    setCodeLogin(on);
    setSentTo(null);
    setCode("");
    setError(null);
    setNotice(null);
  };

  const send = async (via: "email" | "sms") => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api.requestCode(
        {
          phone: cleanPhone,
          email: emailOk ? cleanEmail : undefined,
          channel: via,
          captcha: captcha.token,
        },
        lang,
      );
      setChannel(r.channel);
      setSentTo(r.sentTo);
      setPhoneSent(r.phone);
      setDevCode(r.devCode);
      // Numărul spune dacă e cont nou sau nu; trecem singuri pe tabul potrivit, fără să pierdem ce ai scris.
      if (r.newAccount && !register) {
        setMode("register");
        setNotice(t("login.noAccount"));
      } else if (!r.newAccount && register) {
        // Numărul are deja cont: codul a plecat deja (pe e-mailul contului sau prin SMS), deci intră direct cu el.
        if (!social) setCodeLogin(true);
        setMode("login");
        setNotice(t("login.hasAccount"));
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "email_mismatch") {
        // Numărul are deja cont, cu alt e-mail: nu-l lăsăm pe „Creează cont”, ci îi arătăm cum intră (e-mailul contului sau SMS).
        if (!social) setCodeLogin(true);
        setMode("login");
        setNotice(
          t(business?.otpSms === false ? "login.otherEmailNoSms" : "login.otherEmailSms"),
        );
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
      // Fiecare bifă merge pentru un singur cod: pentru „Retrimite” sau altă încercare se face una nouă.
      if (captcha.required) captcha.reset();
    }
  };

  // Codul de recomandare nu s-a aplicat: îi spunem clientului de ce (ex. „Nu se aplică pentru că sunteți deja client”).
  const referralNotice = (r?: string) => {
    const key = r === "existing_client" ? "login.refExisting" : r === "invalid" ? "login.refInvalid" : null;
    if (!key) return;
    const m = t(key);
    if (Platform.OS === "web") window.alert(m);
    else Alert.alert(t("login.ref"), m);
  };

  const finish = async (token: string) => {
    // Tastatura și salvarea parolei se închid înainte să dispară ecranul de intrare.
    Keyboard.dismiss();
    void clearQr();
    await signIn(token);
    await onDone(token);
  };

  const onSocial = async (r: SocialResult) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.socialSignIn(r);
      if (res.token) return await finish(res.token);
      if (!res.ticket) return;
      setSocial({ ticket: res.ticket, email: res.email ?? null });
      setNeedCode(false);
      setMode("register");
      if (res.name) setName(res.name);
      if (res.email) setEmail(res.email);
      setNotice(t("login.socialMore"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // Contul nou din Apple / Google: e-mailul e confirmat de ei, deci nu mai trimitem cod.
  const completeSocial = async () => {
    if (!social) return;
    setBusy(true);
    setError(null);
    try {
      const { token, referral } = await api.socialComplete({
        ticket: social.ticket,
        phone: cleanPhone,
        name: name.trim(),
        lang,
        acceptTerms: accepted,
        ...signed,
        marketing,
        birthDate: parseBirth(birth) ?? undefined,
        ref: ref.trim() || undefined,
        qr: await pendingQr(),
      });
      referralNotice(referral);
      await finish(token);
    } catch (e) {
      // Numărul are deja cont (sau e-mailul nu e confirmat): îl confirmăm o dată cu codul, iar contul extern se leagă.
      if (
        e instanceof ApiError &&
        (e.code === "phone_has_account" || e.code === "code_required")
      ) {
        setNeedCode(true);
        if (e.code === "phone_has_account") setMode("login");
        setNotice(errorMessage(e));
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const { token, referral } = await api.verifyCode({
        phone: phoneSent!,
        code,
        name: name.trim(),
        lang,
        // La intrare, acordul e cel din textul de sub buton (pentru clienții adăugați din panou, care nu l-au dat încă).
        acceptTerms: register ? accepted : true,
        ...(register ? signed : null),
        marketing: register ? marketing : false,
        birthDate: register ? (parseBirth(birth) ?? undefined) : undefined,
        email: emailOk ? cleanEmail : undefined,
        // Codul de recomandare merge și când numărul avea deja cont (ex. client adus din panou sau din Barberly, care intră
        // prima dată în aplicație și a trecut singur pe „Intră”); serverul îl leagă doar la prima intrare.
        ref: ref.trim() || undefined,
        qr: await pendingQr(),
        socialTicket: social?.ticket,
        password: register && !social ? password : undefined,
      });
      referralNotice(referral);
      await finish(token);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, el: ReactNode, hint?: string | null) => (
    <View style={{ marginTop: space.md }}>
      <Text style={local.label}>{label}</Text>
      {el}
      {hint ? <Text style={local.hint}>{hint}</Text> : null}
    </View>
  );

  const socialOnly = !!social && !needCode;
  // E-mailul vine de la Apple / Google doar la contul nou; la intrare (cont existent) se poate scrie e-mailul contului.
  const emailLocked = !!sentTo || (register && !!social?.email);

  // „Folosește alt e-mail”: renunțăm la legarea cu Apple / Google și revenim la formularul obișnuit, cu e-mailul gol.
  const dropSocial = () => {
    setSocial(null);
    setNeedCode(false);
    setEmail("");
    setSentTo(null);
    setCode("");
    setError(null);
    setNotice(null);
  };

  return (
    <View>
      {!social && !sentTo && !(asStaff && !register) ? (
        <SocialLogin
          social={business?.social}
          busy={busy}
          onToken={(r) => void onSocial(r)}
        />
      ) : null}
      <View style={local.tabs} accessibilityRole="tablist">
        {(["login", "register"] as const).map((m) => (
          <Pressable
            key={m}
            onPress={() => switchMode(m)}
            style={[local.tab, mode === m && local.tabOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === m }}
          >
            <Text style={[local.tabText, mode === m && local.tabTextOn]}>
              {t(m === "login" ? "login.tabLogin" : "login.tabRegister")}
            </Text>
          </Pressable>
        ))}
      </View>

      {allowStaff && !register && !social ? (
        <View style={{ marginBottom: space.md }}>
          <Segmented
            options={[t("login.asClient"), t("login.asBarber")]}
            value={asStaff ? 1 : 0}
            onChange={(i) => (
              setAsStaff(i === 1),
              setError(null),
              setNotice(null)
            )}
          />
        </View>
      ) : null}

      {allowStaff && asStaff && !register && !social ? (
        <>
          <Text style={local.headline}>{t("login.titleBarber")}</Text>
          <View style={{ marginTop: space.md }}>
            <StaffLoginForm onDone={() => router.replace("/staff/calendar")} />
          </View>
        </>
      ) : passwordMode ? (
        <>
          <Text style={local.headline}>{t("login.titleLogin")}</Text>
          <Text style={local.sub}>{t("login.subPassword")}</Text>
          {notice ? (
            <View style={local.notice}>
              <Ionicons
                name="information-circle"
                size={18}
                color={colors.gold}
              />
              <Text style={[styles.text, { flex: 1, fontSize: 13 }]}>
                {notice}
              </Text>
            </View>
          ) : null}
          <PasswordLogin
            onDone={finish}
            initialIdentifier={cleanEmail || cleanPhone}
          />
          <Pressable
            onPress={() => chooseCode(true)}
            style={{ marginTop: space.md, alignItems: "center" }}
            accessibilityRole="button"
          >
            <Text style={{ color: colors.gold, fontSize: 14, fontWeight: "600" }}>
              {t(business?.otpSms === false ? "login.useCodeEmail" : "login.useCode")}
            </Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={local.headline}>
            {t(register ? "login.titleRegister" : "login.titleLogin")}
          </Text>
          <Text style={local.sub}>
            {t(register ? "login.subRegister" : "login.subLogin")}
          </Text>

          {notice ? (
            <View style={local.notice}>
              <Ionicons
                name="information-circle"
                size={18}
                color={colors.gold}
              />
              <Text style={[styles.text, { flex: 1, fontSize: 13 }]}>
                {notice}
              </Text>
            </View>
          ) : null}

          {register
            ? field(
                t("login.name"),
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={t("login.namePh")}
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                  autoComplete="name"
                />,
              )
            : null}
          {field(
            t("login.phone"),
            <TextInput
              value={phone}
              onChangeText={setPhone}
              editable={!sentTo}
              placeholder="07xx xxx xxx"
              placeholderTextColor={colors.muted}
              style={[styles.input, sentTo ? local.locked : null]}
              keyboardType="phone-pad"
              autoComplete="tel"
            />,
          )}
          {field(
            t(register ? "login.email" : "login.emailLogin"),
            <TextInput
              value={email}
              onChangeText={setEmail}
              editable={!emailLocked}
              placeholder={t("account.emailPh")}
              placeholderTextColor={colors.muted}
              style={[styles.input, emailLocked ? local.locked : null]}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
            />,
            t(register ? "login.emailHintRegister" : "login.emailHintLogin"),
          )}
          {social && !sentTo ? (
            <Pressable
              onPress={dropSocial}
              style={{ marginTop: space.sm }}
              accessibilityRole="button"
            >
              <Text style={{ color: colors.gold, fontSize: 13, fontWeight: "600" }}>
                {t("login.otherEmail")}
              </Text>
            </Pressable>
          ) : null}
          {register ? (
            <>
              {field(
                t("login.birth"),
                <TextInput
                  value={birth}
                  onChangeText={setBirth}
                  placeholder={t("login.birthPh")}
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                  keyboardType="numbers-and-punctuation"
                  maxLength={10}
                />,
                t(
                  birth.length >= 8 && !birthOk
                    ? "login.birthBad"
                    : "login.birthHint",
                ),
              )}
              {!social
                ? field(
                    t("login.password"),
                    <PasswordInput
                      value={password}
                      onChange={setPassword}
                      placeholder={t("pw.newPasswordPh")}
                      autoComplete="new-password"
                    />,
                    t("pw.rule"),
                  )
                : null}
              {field(
                t("login.ref"),
                <TextInput
                  value={ref}
                  onChangeText={(v) => setRef(v.toUpperCase())}
                  placeholder={t("login.refPh")}
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={12}
                />,
                t("login.refHint"),
              )}
            </>
          ) : null}

          {sentTo ? (
            <View style={local.codeBox}>
              <Text style={local.label}>
                {t(channel === "email" ? "login.codeEmail" : "login.codeSms", {
                  to: sentTo,
                })}
              </Text>
              <TextInput
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
                placeholder="• • • • • •"
                placeholderTextColor={colors.muted}
                style={[styles.input, local.code]}
                keyboardType="number-pad"
                autoComplete={channel === "sms" ? "sms-otp" : "one-time-code"}
                textContentType="oneTimeCode"
                maxLength={6}
                autoFocus
              />
              {usingMock ? (
                <Text style={local.hint}>{t("login.mockCode")}</Text>
              ) : devCode ? (
                <Text style={local.hint}>
                  {t("login.devCode", { code: devCode })}
                </Text>
              ) : null}
              <Pressable
                onPress={() => {
                  setSentTo(null);
                  setCode("");
                  setNotice(null);
                }}
                style={{ marginTop: space.sm }}
              >
                <Text
                  style={{
                    color: colors.gold,
                    fontSize: 13,
                    fontWeight: "600",
                  }}
                >
                  {t("login.change")}
                </Text>
              </Pressable>
            </View>
          ) : null}

          {register ? (
            <>
              {/* Termenii și politica: se citesc până jos și se semnează în fereastra lor, apoi apare aici „Semnat”. */}
              <Check
                checked={accepted}
                onPress={() => setSignOpen(true)}
                label={signed ? t("sign.done", { name: signed.signature }) : t("sign.open")}
              >
                {signed ? (
                  t("sign.done", { name: signed.signature })
                ) : (
                  <Text style={{ color: colors.gold, fontWeight: "600" }}>
                    {t("sign.open")}
                  </Text>
                )}
              </Check>
              <LegalSign
                visible={signOpen}
                closeLabel={t("nav.back")}
                onClose={() => setSignOpen(false)}
                onSign={async (s) => {
                  setSigned(s);
                  setSignOpen(false);
                }}
              />
              <Check
                checked={marketing}
                onPress={() => setMarketing((m) => !m)}
                label={t("login.marketing")}
              >
                {t("login.marketing")}
              </Check>
            </>
          ) : null}

          {error ? (
            <Text style={{ color: colors.danger, marginTop: space.sm }}>
              {error}
            </Text>
          ) : null}

          {!sentTo && !(socialOnly && register) ? captcha.element : null}

          <View style={{ marginTop: space.lg }}>
            {socialOnly && register ? (
              <Button
                title={t("login.socialDone")}
                disabled={!phoneOk || !nameOk || !birthOk || !accepted}
                loading={busy}
                onPress={completeSocial}
              />
            ) : sentTo ? (
              <Button
                title={
                  submitTitle ??
                  t(register ? "login.submitRegister" : "login.submitLogin")
                }
                disabled={
                  code.length !== 6 ||
                  (register &&
                    (!accepted ||
                      !birthOk ||
                      !emailOk ||
                      !nameOk ||
                      !passwordOk))
                }
                loading={busy}
                onPress={verify}
              />
            ) : (
              <>
                <Button
                  title={t(register ? "login.continue" : "login.sendCode")}
                  disabled={!canSend || !emailOk || !captcha.ready}
                  loading={busy}
                  onPress={() => send("email")}
                />
                {business?.otpSms === false ? null : (
                  <Pressable
                    onPress={() => send("sms")}
                    disabled={!canSend || busy || !captcha.ready}
                    style={{
                      marginTop: space.md,
                      alignItems: "center",
                      opacity: !canSend || !captcha.ready ? 0.4 : 1,
                    }}
                    accessibilityRole="button"
                  >
                    <Text
                      style={{
                        color: colors.gold,
                        fontSize: 14,
                        fontWeight: "600",
                      }}
                    >
                      {t("login.sendSms")}
                    </Text>
                  </Pressable>
                )}
              </>
            )}
          </View>
          {codeLogin && !register && !social ? (
            <Pressable
              onPress={() => chooseCode(false)}
              style={{ marginTop: space.md, alignItems: "center" }}
              accessibilityRole="button"
            >
              <Text style={{ color: colors.gold, fontSize: 14, fontWeight: "600" }}>
                {t("login.usePassword")}
              </Text>
            </Pressable>
          ) : null}
        </>
      )}

      {!register && !asStaff ? (
        <Text
          style={[local.hint, { textAlign: "center", marginTop: space.md }]}
        >
          {t("login.implicit")}{" "}
          <Text
            style={{ color: colors.gold }}
            onPress={() => router.push("/legal/terms")}
          >
            {t("login.terms")}
          </Text>{" "}
          {t("login.and")}{" "}
          <Text
            style={{ color: colors.gold }}
            onPress={() => router.push("/legal/privacy")}
          >
            {t("login.privacy")}
          </Text>
          .
        </Text>
      ) : null}

      {asStaff && !register ? null : (
        <Pressable
          onPress={() => switchMode(register ? "login" : "register")}
          style={{ marginTop: space.lg, alignItems: "center" }}
          accessibilityRole="button"
        >
          <Text style={styles.muted}>
            {t(register ? "login.haveAccount" : "login.noAccountYet")}{" "}
            <Text style={{ color: colors.gold, fontWeight: "700" }}>
              {t(register ? "login.tabLogin" : "login.tabRegister")}
            </Text>
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function Check({
  checked,
  onPress,
  label,
  children,
}: {
  checked: boolean;
  onPress: () => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: "row",
        gap: space.sm,
        alignItems: "flex-start",
        marginTop: space.md,
      }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
    >
      <Ionicons
        name={checked ? "checkbox" : "square-outline"}
        size={22}
        color={checked ? colors.gold : colors.muted}
      />
      <Text style={[styles.muted, { flex: 1, fontSize: 13, lineHeight: 19 }]}>
        {children}
      </Text>
    </Pressable>
  );
}

const local = StyleSheet.create({
  tabs: {
    flexDirection: "row",
    backgroundColor: colors.cardAlt,
    borderRadius: radius.pill,
    padding: 4,
    marginBottom: space.lg,
  },
  tab: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: radius.pill,
    alignItems: "center",
  },
  tabOn: { backgroundColor: colors.gold },
  tabText: { color: colors.muted, fontWeight: "700", fontSize: 15 },
  tabTextOn: { color: colors.onGold },
  headline: {
    color: colors.text,
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  sub: { color: colors.muted, fontSize: 15, lineHeight: 21, marginTop: 6 },
  label: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
  },
  hint: { color: colors.muted, fontSize: 12, marginTop: 5 },
  locked: { opacity: 0.6 },
  notice: {
    flexDirection: "row",
    gap: space.sm,
    alignItems: "flex-start",
    backgroundColor: colors.cardAlt,
    borderRadius: radius.md,
    padding: space.sm,
    marginTop: space.md,
    borderWidth: 1,
    borderColor: colors.goldDark,
  },
  codeBox: {
    marginTop: space.lg,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.gold,
    backgroundColor: colors.card,
  },
  code: {
    fontSize: 26,
    letterSpacing: 8,
    textAlign: "center",
    fontWeight: "800",
  },
});

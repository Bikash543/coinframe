export const riskAgreement = {
  version: "crypto-risk-v1",
  notice:
    "Coinframe provides market data and simulations for educational purposes only. It does not provide financial advice. Crypto is high risk. Some crypto products are unregulated, depending on where you live. You could lose all the money you invest.",
  acceptance: "I have read and agree to this risk disclosure.",
} as const;

export function signupConsent(data: FormData) {
  if (data.get("riskAgreement") !== riskAgreement.version) return null;
  return { risk_agreement_version: riskAgreement.version, risk_agreement_accepted: true };
}

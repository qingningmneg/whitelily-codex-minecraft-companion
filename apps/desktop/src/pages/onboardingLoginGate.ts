export interface OnboardingAccountState {
  readonly status: string;
}

export interface ModelCatalogProbe {
  readonly models: readonly { readonly id: string }[];
}

/**
 * Onboarding used to demand a ChatGPT sign-in before anything else, which walls
 * off a key-based provider such as DeepSeek: it never has an account, but it does
 * serve a model catalog. Only ask for the login step when the catalog really is
 * unavailable, and fall back to the login step when the probe itself fails.
 */
export async function requiresChatGptLogin(
  account: OnboardingAccountState,
  probeCatalog: () => Promise<ModelCatalogProbe>,
): Promise<boolean> {
  if (account.status === "signed_in") return false;
  try {
    const catalog = await probeCatalog();
    return catalog.models.length === 0;
  } catch {
    return true;
  }
}

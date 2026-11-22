import tseslint from "typescript-eslint";

/**
 * API modules from left to right. A module may import only modules to its left, and only through
 * their index.js; a schema.ts may also import another module's schema.js, for foreign keys.
 * Patterns start with ../** so files in a module's subfolders are held to the same rules
 * (so never name a module's own subfolder after another module).
 */
const MODULES = ["studio", "contacts", "library", "projects", "items", "portal", "payments", "procurement", "changes", "messages"];

const restrict = (patterns) => ({ "no-restricted-imports": ["error", { patterns }] });

// A later config replaces a rule instead of merging it, so every API config repeats NO_WEB and every web config NO_API.
const NO_WEB = { group: ["**/apps/web/**", "**/web/src/**", "@setti/web", "@setti/web/*"], message: "The API must not depend on the web app." };
const NO_API = { group: ["**/apps/api/**", "**/api/src/**", "**/api/dist/**", "@setti/api", "@setti/api/*"], message: "The web app talks to the API only over HTTP; share types through @setti/contracts." };

function moduleRules(name, index, { schemaFile }) {
  const right = MODULES.slice(index + 1).map((other) => ({
    group: [`../**/${other}`, `../**/${other}/**`],
    message: `${name} cannot depend on ${other}: dependencies point left only (${MODULES.join(" ← ")}). Use a registered check or let ${other} pull instead.`,
  }));
  const left = MODULES.slice(0, index).map((other) => ({
    group: [`../**/${other}/**`, `!../**/${other}/index.js`, ...(schemaFile ? [`!../**/${other}/schema.js`] : [])],
    message: `Import ${other} through ../${other}/index.js${schemaFile ? " (schema.ts may also use ../" + other + "/schema.js for foreign keys)" : ""}.`,
  }));
  return restrict([NO_WEB, ...right, ...left]);
}

// The payments module's own rules repeat what moduleRules gives every module (a later config replaces a rule).
const PAYMENTS_INDEX = MODULES.indexOf("payments");
const PAYMENTS_RIGHT = { group: MODULES.slice(PAYMENTS_INDEX + 1).flatMap((other) => [`../**/${other}`, `../**/${other}/**`]), message: "payments cannot depend on modules to its right." };
const PAYMENTS_LEFT = MODULES.slice(0, PAYMENTS_INDEX).map((other) => ({ group: [`../**/${other}/**`, `!../**/${other}/index.js`], message: `Import ${other} through ../${other}/index.js.` }));

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "apps/api/drizzle/**"] },
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    rules: restrict([NO_API]),
  },
  // Web layers: app (routes, shell) → features → shared. A feature uses another feature only through its api.ts.
  {
    files: ["apps/web/src/features/**/*.{ts,tsx}"],
    rules: restrict([NO_API, { group: ["**/app/**"], message: "Features must not depend on the app wiring (routes, shell)." }]),
  },
  {
    files: ["apps/web/src/shared/**/*.{ts,tsx}"],
    rules: restrict([NO_API, { group: ["**/features/**", "**/app/**"], message: "shared/ must not depend on features or the app wiring." }]),
  },
  {
    files: ["packages/contracts/**/*.ts"],
    rules: restrict([{ group: ["**/apps/**", "**/api/src/**", "**/web/src/**", "@setti/api", "@setti/web"], message: "Contracts must not depend on an app." }]),
  },
  {
    files: ["apps/api/**/*.ts"],
    rules: restrict([NO_WEB]),
  },
  {
    files: ["apps/api/src/shared/**/*.ts"],
    rules: restrict([NO_WEB, { group: ["**/modules/**"], message: "shared/ must not depend on any module." }]),
  },
  ...MODULES.flatMap((name, index) => [
    { files: [`apps/api/src/modules/${name}/**/*.ts`], rules: moduleRules(name, index, { schemaFile: false }) },
    { files: [`apps/api/src/modules/${name}/schema.ts`], rules: moduleRules(name, index, { schemaFile: true }) },
  ]),
  // Payment providers sit behind one door (DESIGN 6.9, decision 54): payment rules reach an adapter only
  // through providers/index.js, and an adapter knows the neutral interface, never the rules.
  {
    files: ["apps/api/src/modules/payments/*.ts"],
    ignores: ["apps/api/src/modules/payments/schema.ts"],
    rules: restrict([NO_WEB, PAYMENTS_RIGHT, ...PAYMENTS_LEFT, { group: ["./providers/*/**", "./providers/*/*", "!./providers/index.js"], message: "Use a payment provider only through ./providers/index.js, never an adapter directly." }]),
  },
  {
    files: ["apps/api/src/modules/payments/providers/*/**/*.ts"],
    rules: restrict([NO_WEB, { group: ["../../**", "../index.js", "!../../../../shared/**"], message: "A payment adapter depends only on providers/provider.ts (and shared/), never on Setti's payment rules or other modules." }]),
  },
);

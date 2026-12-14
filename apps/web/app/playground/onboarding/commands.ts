export const deployment = process.env.NEXT_PUBLIC_CONVEX_URL;
export const installCommand = "npm install -g @useconvoy/cli";
export const setupCommand = (tui: boolean) => (tui ? "convoy tui" : "convoy login");

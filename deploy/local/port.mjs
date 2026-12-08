// The mirror's port, in one place: the tunnel has to point at the port the runner
// actually listens on.
export const PORT = Number(process.env.PORT || 8791) || 8791;

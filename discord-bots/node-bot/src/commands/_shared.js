/** Shared autocomplete for the `server` option used by every command. */
export async function serverAutocomplete(interaction, ptero) {
  const focused = interaction.options.getFocused().toLowerCase();
  let servers = [];
  try {
    servers = await ptero.listServers();
  } catch {
    /* autocomplete must never throw */
  }
  const choices = servers
    .filter((s) => s.name.toLowerCase().includes(focused) || s.identifier.toLowerCase().includes(focused))
    .slice(0, 25)
    .map((s) => ({ name: `${s.name} (${s.identifier})`.slice(0, 100), value: s.identifier }));
  await interaction.respond(choices);
}

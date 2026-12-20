// First-run rules for Trust5.
//
// A store install has no provider configured yet, so Trust5 opens the settings
// page once right after install. Updates and browser restarts keep the current
// settings and must not open the settings page by themselves.

function shouldOpenSettingsOnInstall(details) {
    return !!(details && details.reason === "install");
}

module.exports = { shouldOpenSettingsOnInstall };

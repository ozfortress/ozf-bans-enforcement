/**
 * ozfortress bans enforcement plugin
 *  by ozfortress development team
 *
 *
 * ozfortress bans enforcement plugin © 2025 by ozfortress Development Team is licensed under CC BY-NC-ND 4.0
 *
 * see included LICENSE.md for more information
 * if you have not received a copy of the license
 * please consult https://creativecommons.org/licenses/by-nc-nd/4.0/
 */

#include <sourcemod>
#include <basecomm>
#include <ripext>

#pragma semicolon 1
#pragma newdecls required

#define PLUGIN_VERSION   "3.0.0"
#define API_CHECK_PATH   "/api/v1/bans/check"
#define API_USER_AGENT   "ozf-bans-enforcement/3.0.0"
#define API_TIMEOUT_MIN  1.0
#define API_TIMEOUT_MAX  60.0
#define LOG_THROTTLE_SEC 30.0

public Plugin myinfo =
{
    name        = "ozfortress Bans Enforcement",
    author      = "ozfortress",
    description = "Enforces bans, including comms bans, from ozfortress on any server",
    version     = PLUGIN_VERSION,
    url         = "https://github.com/ozfortress/ozf-bans-enforcement",
};

ConVar    g_bWarn;
ConVar    g_bEnforce;
ConVar    g_bEnforceComms;
ConVar    g_cvApiUrl;
ConVar    g_cvApiTimeout;

bool      g_bHasCommsWarned[MAXPLAYERS + 1];
bool      g_bHasChecked[MAXPLAYERS + 1];
bool      g_bRequestPending[MAXPLAYERS + 1];
char      g_sCheckedAuth[MAXPLAYERS + 1][32];
char      g_sPendingAuth[MAXPLAYERS + 1][32];
int       g_iRequestToken[MAXPLAYERS + 1];
float     g_fLastLogTime;

public void OnPluginStart()
{
    g_bWarn         = CreateConVar("ozf_bans_warn", "1", "Whether to warn players about bans.", FCVAR_NOTIFY, true, 0.0, true, 1.0);
    g_bEnforce      = CreateConVar("ozf_bans_enforce", "0", "Whether to enforce bans.", FCVAR_NOTIFY, true, 0.0, true, 1.0);
    g_bEnforceComms = CreateConVar("ozf_bans_enforce_comms", "0", "Whether to enforce comms bans.", FCVAR_NOTIFY, true, 0.0, true, 1.0);
    g_cvApiUrl      = CreateConVar("ozf_bans_api_url", "https://bans.sterling.rsl.tf", "Base URL of the ozfortress public ban-check API.", FCVAR_NOTIFY);
    g_cvApiTimeout  = CreateConVar("ozf_bans_api_timeout", "5.0", "Timeout in seconds for public ban-check API requests.", FCVAR_NOTIFY, true, API_TIMEOUT_MIN, true, API_TIMEOUT_MAX);

    HookConVarChange(g_bWarn, ConVarChanged);
    HookConVarChange(g_bEnforce, ConVarChanged);
    HookConVarChange(g_bEnforceComms, ConVarChanged);
    HookConVarChange(g_cvApiUrl, ConVarChanged);

    g_fLastLogTime = -LOG_THROTTLE_SEC;
    LoadTranslations("ozf_bans.phrases.txt");
}

public void ConVarChanged(ConVar convar, const char[] oldValue, const char[] newValue)
{
    if (convar == g_bWarn)
    {
        if (StrEqual(newValue, "1"))
        {
            if (GetConVarBool(g_bEnforceComms))
            {
                for (int i = 1; i <= MaxClients; i++)
                {
                    if (!IsClientConnected(i) || IsFakeClient(i))
                    {
                        continue;
                    }
                    char auth[64];
                    if (!GetClientAuthId(i, AuthId_Steam2, auth, sizeof(auth)))
                    {
                        continue;
                    }
                    if (IsValidSteam2(auth))
                    {
                        RequestBanCheck(i, auth, true);
                    }
                }
            }
        }
        else
        {
            for (int i = 1; i <= MaxClients; i++)
            {
                g_bHasCommsWarned[i] = false;
            }
        }
    }
    else if (convar == g_bEnforce)
    {
        if (StrEqual(newValue, "1"))
        {
            RecheckAllConnected();
        }
    }
    else if (convar == g_bEnforceComms)
    {
        if (StrEqual(newValue, "1"))
        {
            RecheckAllConnected();
        }
        else
        {
            for (int i = 1; i <= MaxClients; i++)
            {
                if (IsClientConnected(i))
                {
                    BaseComm_SetClientMute(i, false);
                    BaseComm_SetClientGag(i, false);
                }
            }
        }
    }
    else if (convar == g_cvApiUrl)
    {
        if (GetConVarBool(g_bEnforce) || GetConVarBool(g_bEnforceComms))
        {
            RecheckAllConnected();
        }
    }
}

void RecheckAllConnected()
{
    for (int i = 1; i <= MaxClients; i++)
    {
        if (!IsClientConnected(i) || IsFakeClient(i))
        {
            continue;
        }
        char auth[64];
        if (!GetClientAuthId(i, AuthId_Steam2, auth, sizeof(auth)))
        {
            continue;    // No steam id, wait for auth
        }
        if (IsValidSteam2(auth))
        {
            RequestBanCheck(i, auth, true);
        }
    }
}

public void OnClientAuthorized(int client, const char[] auth)
{
    HandleBanAction(client, auth);
}

public void OnClientPutInServer(int client)
{
    if (IsFakeClient(client))
    {
        return;    // Ignore bots
    }
    char auth[64];
    bool success = GetClientAuthId(client, AuthId_Steam2, auth, sizeof(auth));
    if (!success)
    {
        return;    // No steam id, wait for auth
    }
    HandleBanAction(client, auth);
}

void HandleBanAction(int client, const char[] auth)
{
    if (IsFakeClient(client))
    {
        return;    // Ignore bots
    }
    if (!IsValidSteam2(auth))
    {
        return;
    }
    if (!GetConVarBool(g_bEnforce) && !GetConVarBool(g_bEnforceComms))
    {
        return;
    }
    RequestBanCheck(client, auth, false);
}

bool IsValidSteam2(const char[] auth)
{
    if (auth[0] == '\0')
    {
        return false;
    }
    if (StrContains(auth, "STEAM_ID_PENDING") != -1)
    {
        return false;
    }
    return StrContains(auth, "STEAM_") == 0;
}

public void OnClientDisconnect(int client)
{
    if (client < 1 || client > MaxClients)
    {
        return;
    }
    g_bHasCommsWarned[client] = false;
    g_bHasChecked[client]     = false;
    g_bRequestPending[client] = false;
    g_sCheckedAuth[client][0] = '\0';
    g_sPendingAuth[client][0] = '\0';
    g_iRequestToken[client]++;
}

void RequestBanCheck(int client, const char[] auth, bool force)
{
    if (client < 1 || client > MaxClients || !IsClientConnected(client) || IsFakeClient(client))
    {
        return;
    }
    if (!IsValidSteam2(auth))
    {
        return;
    }
    if (!force && g_bHasChecked[client] && StrEqual(g_sCheckedAuth[client], auth))
    {
        return;    // Already requested for this client/auth pair
    }

    char baseUrl[256];
    g_cvApiUrl.GetString(baseUrl, sizeof(baseUrl));
    int urlLength = strlen(baseUrl);
    while (urlLength > 0 && (baseUrl[urlLength - 1] == '/' || baseUrl[urlLength - 1] == ' ' || baseUrl[urlLength - 1] == '\t'))
    {
        baseUrl[--urlLength] = '\0';
    }
    if (urlLength == 0)
    {
        LogThrottled("ozf_bans_api_url is empty; skipping ban check for client %d", client);
        return;
    }

    g_iRequestToken[client]++;
    if (g_iRequestToken[client] <= 0)
    {
        g_iRequestToken[client] = 1;
    }
    int token = g_iRequestToken[client];
    g_bHasChecked[client]     = true;
    g_bRequestPending[client] = true;
    strcopy(g_sCheckedAuth[client], sizeof(g_sCheckedAuth[]), auth);
    strcopy(g_sPendingAuth[client], sizeof(g_sPendingAuth[]), auth);

    char url[512];
    Format(url, sizeof(url), "%s%s", baseUrl, API_CHECK_PATH);

    HTTPRequest request = new HTTPRequest(url);
    request.AppendQueryParam("steamid", "%s", auth);
    request.SetHeader("User-Agent", API_USER_AGENT);
    request.SetHeader("Accept", "application/json");

    int timeout = RoundToNearest(GetConVarFloat(g_cvApiTimeout));
    if (timeout < 1)
    {
        timeout = 1;
    }
    request.Timeout = timeout;
    request.ConnectTimeout = timeout;

    int payload = token * 256 + client;
    request.Get(OnBanCheckResponse, payload);
}

void OnBanCheckResponse(HTTPResponse response, any value)
{
    int payload = view_as<int>(value);
    int client = payload % 256;
    int token = payload / 256;

    if (client < 1 || client > MaxClients || !IsClientConnected(client))
    {
        return;
    }
    if (!g_bRequestPending[client] || token != g_iRequestToken[client])
    {
        return;    // Stale response from an earlier check or session
    }
    g_bRequestPending[client] = false;

    if (response.Status != HTTPStatus_OK)
    {
        LogThrottled("Ban check for client %d failed with HTTP status %d; failing open", client, response.Status);
        return;
    }

    JSONObject data = view_as<JSONObject>(response.Data);
    if (data == null)
    {
        LogThrottled("Ban check for client %d returned no JSON data; failing open", client);
        return;
    }
    if (!data.HasKey("schemaVersion") || !data.HasKey("banned") || !data.HasKey("commsBanned"))
    {
        LogThrottled("Ban check for client %d returned an unexpected contract payload; failing open", client);
        return;
    }
    if (data.GetInt("schemaVersion") != 1)
    {
        LogThrottled("Ban check for client %d returned unsupported schemaVersion; failing open", client);
        return;
    }

    char currentAuth[64];
    if (!GetClientAuthId(client, AuthId_Steam2, currentAuth, sizeof(currentAuth)))
    {
        return;
    }
    if (!StrEqual(currentAuth, g_sPendingAuth[client]))
    {
        return;    // Client identity changed while the request was in flight
    }

    ApplyBanResult(client, data.GetBool("banned"), data.GetBool("commsBanned"));
}

void ApplyBanResult(int client, bool banned, bool commsBanned)
{
    if (banned && GetConVarBool(g_bEnforce))
    {
        char sClientName[64];
        GetClientName(client, sClientName, sizeof(sClientName));
        KickClient(client, "%t", "ozf_bans_kicked");
        if (GetConVarBool(g_bWarn))
        {
            PrintToChatAll("%t", "ozf_bans_warn", sClientName);
        }
    }

    if (commsBanned && GetConVarBool(g_bEnforceComms))
    {
        BaseComm_SetClientMute(client, true);
        BaseComm_SetClientGag(client, true);
        if (GetConVarBool(g_bWarn) && !g_bHasCommsWarned[client])
        {
            char sClientName[64];
            GetClientName(client, sClientName, sizeof(sClientName));
            PrintToChat(client, "%t", "ozf_bans_comms_warn", sClientName);
            g_bHasCommsWarned[client] = true;
        }
    }
}

void LogThrottled(const char[] format, any ...)
{
    float now = GetGameTime();
    if (now - g_fLastLogTime < LOG_THROTTLE_SEC)
    {
        return;
    }
    g_fLastLogTime = now;

    char buffer[256];
    VFormat(buffer, sizeof(buffer), format, 2);
    LogError("ozf-bans: %s", buffer);
}

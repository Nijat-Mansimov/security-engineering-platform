<#--
  SEP login layout. Same macro signature as the base theme so every Keycloak
  login page renders inside it. Only the social providers below (GitHub, Google,
  Microsoft) get buttons; tenant SSO brokers ("sso-<tenant>") are never listed
  on the shared sign-in page — users reach them through "Sign in with SSO".
-->
<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false>
<!DOCTYPE html>
<html class="${properties.kcHtmlClass!}" lang="${lang}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <meta name="color-scheme" content="light dark">
    <title>${msg("loginTitle",(realm.displayName!'SEP'))}</title>
    <link rel="icon" type="image/svg+xml" href="${url.resourcesPath}/img/favicon.svg" />
    <#if properties.styles?has_content>
        <#list properties.styles?split(' ') as style>
            <link href="${url.resourcesPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <script type="importmap">
        { "imports": { "rfc4648": "${url.resourcesCommonPath}/vendor/rfc4648/rfc4648.js" } }
    </script>
    <#if scripts??>
        <#list scripts as script>
            <script src="${script}" type="text/javascript"></script>
        </#list>
    </#if>
    <script type="module">
        import { startSessionPolling } from "${url.resourcesPath}/js/authChecker.js";
        startSessionPolling("${url.ssoLoginInOtherTabsUrl?no_esc}");
    </script>
    <#if authenticationSession??>
        <script type="module">
            import { checkAuthSession } from "${url.resourcesPath}/js/authChecker.js";
            checkAuthSession("${authenticationSession.authSessionIdHash}");
        </script>
    </#if>
</head>
<body class="${properties.kcBodyClass!} ${bodyClass}" data-page-id="login-${pageId}">
<div class="sep-shell">
    <aside class="sep-brand" aria-hidden="true">
        <div class="sep-brand-inner">
            <div class="sep-logo">
                <svg width="132" height="37" viewBox="0 0 230 64" aria-label="SEP"><g transform="translate(0 0) scale(1.0)"><rect width="64" height="64" rx="14" fill="#2CC5B3"/><path d="M12.8,12.8 L42.8,12.8 L51.2,21.2 L51.2,23.6 L23.6,23.6 L23.6,28.4 L51.2,28.4 L51.2,51.2 L21.2,51.2 L12.8,42.8 L12.8,40.4 L40.4,40.4 L40.4,35.6 L12.8,35.6 Z" fill="#04110F"/><path d="M42.8,12.8 L51.2,12.8 L51.2,21.2 Z" fill="#F2A93B"/></g><path d="M84.0,0.0 L120.0,0.0 L128.0,8.0 L128.0,18.0 L97.0,18.0 L97.0,26.0 L128.0,26.0 L128.0,64.0 L92.0,64.0 L84.0,56.0 L84.0,46.0 L115.0,46.0 L115.0,38.0 L84.0,38.0 Z M135.0,0.0 L171.0,0.0 L179.0,8.0 L179.0,18.0 L148.0,18.0 L148.0,26.0 L175.0,26.0 L175.0,38.0 L148.0,38.0 L148.0,46.0 L179.0,46.0 L179.0,64.0 L143.0,64.0 L135.0,56.0 Z M186.0,0.0 L222.0,0.0 L230.0,8.0 L230.0,38.0 L199.0,38.0 L199.0,64.0 L194.0,64.0 L186.0,56.0 Z M199.0,18.0 L217.0,18.0 L217.0,26.0 L199.0,26.0 Z" fill="#E6EDF5" fill-rule="evenodd"/></svg>
            </div>
            <h2 class="sep-brand-title">Detection engineering, run like software</h2>
            <ul class="sep-brand-list">
                <li>Detections as code with pull requests and review</li>
                <li>MITRE ATT&amp;CK validation and coverage on every push</li>
                <li>XQL, SPL and KQL conversion — deterministic first</li>
                <li>Approval-gated deployments to Splunk and Cortex XSIAM</li>
            </ul>
            <p class="sep-brand-foot">Security Engineering Platform</p>
        </div>
    </aside>

    <main class="sep-main">
        <div class="sep-card">
            <div class="sep-mobile-logo">
                <svg width="36" height="36" viewBox="0 0 64 64" aria-label="SEP"><g transform="translate(0 0) scale(1.0)"><rect width="64" height="64" rx="14" fill="#0F8C7E"/><path d="M12.8,12.8 L42.8,12.8 L51.2,21.2 L51.2,23.6 L23.6,23.6 L23.6,28.4 L51.2,28.4 L51.2,51.2 L21.2,51.2 L12.8,42.8 L12.8,40.4 L40.4,40.4 L40.4,35.6 L12.8,35.6 Z" fill="#FFFFFF"/><path d="M42.8,12.8 L51.2,12.8 L51.2,21.2 Z" fill="#F2A93B"/></g></svg>
            </div>
            <header class="sep-card-header">
                <#if !(auth?has_content && auth.showUsername() && !auth.showResetCredentials())>
                    <h1 id="kc-page-title"><#nested "header"></h1>
                <#else>
                    <#nested "show-username">
                    <div id="kc-username" class="sep-attempted">
                        <span id="kc-attempted-username">${auth.attemptedUsername}</span>
                        <a id="reset-login" href="${url.loginRestartFlowUrl}">${msg("restartLoginTooltip")}</a>
                    </div>
                </#if>
                <#if displayRequiredFields>
                    <p class="sep-required-note"><span class="required">*</span> ${msg("requiredFields")}</p>
                </#if>
            </header>

            <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
                <div class="${properties.kcAlertClass!} sep-alert-${message.type}" role="alert">
                    <span class="${properties.kcAlertTitleClass!}">${kcSanitize(message.summary)?no_esc}</span>
                </div>
            </#if>

            <#nested "form">

            <#assign sepSocialAliases = ["github", "google", "microsoft"]>
            <#if ((pageId!'') == "login" || (pageId!'') == "register") && social?? && social.providers?has_content>
                <#assign sepSocial = social.providers?filter(p -> sepSocialAliases?seq_contains(p.alias))>
                <#if sepSocial?has_content>
                    <div class="sep-divider"><span>or</span></div>
                    <ul class="sep-social" aria-label="Other sign-in options">
                        <#list sepSocial as p>
                            <li>
                                <a id="social-${p.alias}" class="sep-btn sep-btn-block sep-social-btn" href="${p.loginUrl}">
                                    <#if p.alias == "github">
                                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>
                                    <#elseif p.alias == "google">
                                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
                                    <#elseif p.alias == "microsoft">
                                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 21 21"><path fill="#F25022" d="M1 1h9v9H1z"/><path fill="#7FBA00" d="M11 1h9v9h-9z"/><path fill="#00A4EF" d="M1 11h9v9H1z"/><path fill="#FFB900" d="M11 11h9v9h-9z"/></svg>
                                    </#if>
                                    <span><#if (pageId!'') == "register">Sign up<#else>Continue</#if> with ${p.displayName!p.alias}</span>
                                </a>
                            </li>
                        </#list>
                    </ul>
                </#if>
            </#if>

            <#if auth?has_content && auth.showTryAnotherWayLink()>
                <form id="kc-select-try-another-way-form" action="${url.loginAction}" method="post" class="sep-another-way">
                    <input type="hidden" name="tryAnotherWay" value="on"/>
                    <button type="submit" class="sep-link-button">${msg("doTryAnotherWay")}</button>
                </form>
            </#if>

            <#if displayInfo>
                <div id="kc-info" class="sep-info">
                    <#nested "info">
                </div>
            </#if>

            <#-- Tenant SSO brokers are not listed here; users name their workspace instead. -->
            <#if (pageId!'') == "login" && (client.baseUrl)?has_content>
                <p class="sep-sso"><a href="${client.baseUrl}login/sso">Sign in with SSO</a></p>
            </#if>
        </div>
        <p class="sep-legal">Protected by your organization’s identity provider · <#if (client.baseUrl)?has_content><a href="${client.baseUrl}">Back to SEP</a></#if></p>
    </main>
</div>
</body>
</html>
</#macro>

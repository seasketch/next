# End-user journeys

> Part of the [2026 campaign record](README.md). Status: draft for iteration, November 2026.

[Catalog index](journeys.md) · [Admin journeys](journeys-admin.md) · [Integration testing](integration-testing.md)

Visitors, participants, and account holders. The map, sketches, surveys, forums, and reports they actually use. This is the critical suite. Every item is tagged `@enduser` plus one theme tag. None of these are `@smoke`.

Setup that an admin would click through (a hidden toolbar, a group-limited forum, a published layer) is arranged in the database or through GraphQL. The test walks the end-user interface. Admin screens are [journeys-admin.md](journeys-admin.md).

---

## Public site and accounts

Intent: a person can find a project, create one, and manage the account that owns it. How a new account comes back to a gated project is [Getting into a project](#getting-into-a-project). Tag: `@homepage`. Sign-in and signup in this suite use the test-mode session and do not call Auth0.

### Homepage and listing

1. An anonymous visitor opens `/`, sees the SeaSketch name, a Sign In control, and a link to Projects. *Covered: `tests/homepage.spec.ts`.*
2. Following Projects opens `/projects`, which lists Demo Samoa. Opening it lands on the project with the map loaded and Sign In still available. *Covered: `tests/homepage.spec.ts`.*
3. A signed-in user whose email is not verified cannot create a project: the form reports that email must be verified.
4. A signed-in verified user creates a project from `/new-project` (name, slug, geography from a template) and lands in that project.
5. Creating a project with a slug that already exists stays on the form and says the URL is already in use.
6. Who sees a project on `/projects`, and what a direct link does, is [Getting into a project](#getting-into-a-project).

### Account

1. `/signin` is how an anonymous visitor starts sign-in. The suite plants the test-mode session and does not open an Auth0 page.
2. A new visitor who signs up and comes back can open `/projects`. The return onto a gated project is [Signup, then the project](#signup-then-the-project). The suite inserts the user and plants the test-mode session. It does not call Auth0.
3. `/account-settings` asks an anonymous visitor to sign in, and shows cache settings to a signed-in user.
4. A signed-in user can set email notification preferences (forum replies, project invites) and see them persist after reload.
5. **bundler-risk.** A value that reaches the client through `REACT_APP_*` today is visible in the running app, so the phase 4 rename is checked by a test and not by reading the bundle. *Covered: the build id in `tests/map-shell.spec.ts`.*

---

## Getting into a project

Intent: every way a person arrives at a project, and either gets in or is stopped with an obvious next step. A visitor who should enter reaches the map they asked for. A visitor who should not enter never sees it, and is not left on a blank page. The doors are public, invite-only, and admins-only, plus whether the project is listed. The people are an anonymous visitor, a signed-in non-participant, someone waiting on approval, an approved participant, and an administrator. Group membership does not open the door. What a group hides is inside the project, in [Forums](#forums). Who may edit a setting stays out of this list. The admin screens are in the [admin catalog](journeys-admin.md#project-settings). These journeys are what the visitor sees. Tag: `@access`. Sign-in and signup use the test-mode session. This suite does not open Auth0.

An invitation is one way in. A formal access request is the other way into an invite-only project when the person has no invite. A signed-in non-participant uses Share Profile and Request Access. That files a pending participant, the map stays closed, and a project administrator approves or denies it on Users & Groups, Access Requests. An anonymous visitor signs in or creates an account to reach that button. Admins-only has no request button. Public projects use Join this Project so sketching and forums can show a name. That join does not wait on approval while the project stays public.

The contact email is a follow-up on the gates that show it. It does not open the project. The address is the project creator's account email, stored when the project is created. No admin screen edits it.

The invite-only gate shows the project's contact email before a request exists, for both a signed-out visitor and a signed-in visitor. A signed-in visitor also has Share Profile and Request Access, which is how they ask to get in. A signed-out visitor has Sign in and Create an account, which is how they reach that button. After the request is filed, the awaiting-approval gate still shows the contact email. The admins-only gate shows a Contact button with the project's email once the visitor is signed in.

### The list and a direct link

1. **Listed public project.** An anonymous visitor opens `/projects`, sees Demo Samoa, and does not see an unlisted project. Opening Demo Samoa loads the map, and Sign in is still available. *Covered: `tests/access.spec.ts` and `tests/homepage.spec.ts`.*
2. **Listed invite-only project.** The card is on `/projects` for an anonymous visitor and for a signed-in non-participant. Opening it shows the invitation gate and does not show the map. The signed-in visitor can share a profile and request access. That files the formal request an administrator approves or denies. The anonymous visitor can sign in or create an account so they can file the same request. The gate shows the project's contact email.
3. **Listed admins-only project.** The card is on `/projects`. Opening it says only administrators may enter, offers Sign in, does not offer Create an account, and does not show the map. A signed-in non-admin sees Admins Only and a Contact button, and is not offered Share Profile and Request Access. The administrator opens the map.
4. **Unlisted admins-only project.** An anonymous visitor and a signed-in non-admin do not see it on `/projects`. A direct link stops both of them the same way as the listed project. The administrator sees the card and opens the map from it. *The hidden row and both closed doors are covered in `tests/access.spec.ts`. The administrator finding the card is covered in `tests/access-inbound.spec.ts`.*
5. **Unlisted invite-only project.** An anonymous visitor and a signed-in non-participant do not see it on `/projects`. A direct link tells the anonymous visitor an invitation is required and offers Sign in and Create an account so they can file a request. The signed-in non-participant gets Share Profile and Request Access, the same formal request as on a listed project. An approved participant sees the card and opens the map from it. *The anonymous list, the direct-link door, and the request button are covered in `tests/access.spec.ts`. The participant's card is covered in `tests/access-inbound.spec.ts`.*
6. **Deep link.** A direct link to a forum, a sketch, or another path under `/:slug/app` stops at the same gate as the project root. When the person is allowed in, they land on that path.
7. **Missing or deleted project.** An unknown slug says `Project "{slug}" not found.` and links to the project list. A deleted project is absent from `/projects`, and its old url says the same thing and does not show the map. The page sets a `prerender-status-code` of 404. The document itself stays HTTP 200 because the client shell is served for every path.

### A public project after sign-in

Joining here shares a profile so sketching and forums can name the person. The map is already open. Access Requests stays hidden while the project is public.

8. **Map without membership.** A signed-in non-participant on a public project sees the map. On a discussion topic they see the prompt to join and no Post Reply button. On sketching tools they see the signed-in Create control (Create, or Create New… when the sidebar is wide) and not the anonymous sign-in prompt. The suite checks those controls. It does not save a sketch or a reply.
9. **Join prompt.** Signing in from that project returns them to Join this Project, with the profile form, rather than dropping them on the homepage. The return URL carries `?pj`, and the project map reads it.
10. **Skip join.** They click Skip for now. The browser remembers the choice. They see the public map. The forums still ask them to join and hide Post Reply. Sketching still shows the signed-in create control. A later visit to the project is not sent back to Join.
11. **Required name.** Join with an empty Full Name stays on the page, marks Full Name as Required, and does not join. *Covered as part of `tests/forums.spec.ts`.*
12. **Saved profile.** After joining, `/:slug/profile` opens the profile modal and a name change is saved.
13. **Already joined.** A participant who opens `/:slug/join` is told they already belong and is sent on to the project.
14. **Admin area wants a profile.** An administrator who has not shared a profile, opening `/:slug/admin`, is asked to join before the admin pages. Skip for now from that prompt lands on the map, not the admin page.

### Asking to join an invite-only project

This is the formal access request. Share Profile and Request Access stores a participant with the profile shared and approval still false. An administrator decides that row on Access Requests. The contact email on the later gates is how someone follows up.

15. **Request, then approval.** A signed-in non-participant shares a profile and requests access. The request stays pending, the map stays hidden, and a reload says the request is awaiting approval and offers the project contact email as a follow-up. A project administrator approves it from Users & Groups, Access Requests. After approval, a reload shows the map. The test may approve through a helper. The screen is in the [admin catalog](journeys-admin.md#users-groups-and-invites). *Covered: `tests/access.spec.ts`.*
16. **Incomplete request.** Sending the request with an empty Full Name stays on the profile form and does not create a pending request.
17. **Denied request.** After an administrator denies the request, a reload of the direct link still does not show the map. The visitor sees the same awaiting-approval gate, with the contact email and no second request button. The row stays on Access Requests, where the administrator can approve it later.
18. **Approved, email not verified.** An approved participant on an invite-only project whose email is not verified sees Email Not Verified, can resend, and does not see the map. The message is written to `e2e-emails/`. Opening that link hits the local verify-email route, which marks the address verified without Auth0, and the same project link then opens the map. Email verification is required for an approved participant. It is not required to open a public project. An unverified administrator still opens an admins-only project. That is intentional.

### An invitation

19. **Member accepts.** `e2e|member` follows an invite email in `e2e-emails/`, lands on Join Project, skips the profile, opens the map, and the invite status is CONFIRMED. *Covered.*
20. **Signed out.** Opened while signed out, that link stays on the invite page, offers Sign In and Create an Account, and leaves the invite unconfirmed. *Covered.*
21. **Existing account is the primary button.** When the invite email already belongs to an account, Sign In is primary and Create an Account is not.
22. **New account is the primary button.** Opened signed out, an admin invite to an email with no account offers Create an Account first. The suite inserts that `e2e|` user the way a first login does, and the confirm URL lets them join. *Covered.*
23. **Admin invite.** An invite with admin privileges lets `e2e|member` past an admins-only gate. Joining and sharing a profile opens the project, including the admin dashboard. *Covered.*
24. **Different email.** A signed-in account whose email is not the invite's is told the invitation was sent to the other address, and can accept as themselves. The other-account button is shown and not followed. *Covered.*
25. **Expired invite.** An invite whose token is already expired shows the expired message, offers the project contact email, and stays unconfirmed. On an invite-only project, a signed-in person can still open the project and file an access request. *Covered: `tests/access.spec.ts`.*
26. **Bad token.** A link with a missing or unreadable token shows an error and does not confirm an invite.
27. **Already used.** Opening an invite that was already accepted says so and links to the project. It does not confirm a second time.
28. **Invite names a group.** Accepting an invite that names a group opens the map, shows the forum limited to that group, and does not show a forum limited to a different group. The group does not decide whether the door opens.

### Signup, then the project

29. **Signup returns to a public project.** A new visitor starts from a public project, and the account that comes back is signed in there with the map open. The suite inserts the user and plants the test-mode session. It does not open the Auth0 form, and it does not call Auth0.
30. **Signup does not approve an invite-only project.** The same return onto an invite-only project shows Share Profile and Request Access. Filing that request leaves the map hidden until an administrator approves it on Access Requests.
31. **Signup is not a way into an admins-only project.** That gate has no Create an account button and no request-access button. Signing in as someone who is not an admin still shows Admins Only, a Contact button, and no map. *Same door as the listed admins-only project.*

### Coming back

32. **Participant returns.** An approved participant opens the project from `/projects` and from a direct link. There is no gate and no join form. The map loads.
33. **Skipped visitor returns.** A signed-in non-participant who already skipped join opens the public project again, sees the map, still sees the join affordances on forums and the signed-in sketching control, and is not sent to Join. *Covered with Skip join.*
34. **Pending request returns.** A person with a pending request opens the invite-only project again and sees the awaiting-approval gate, with the contact email as a follow-up. The map stays hidden until an administrator approves the request.

### When an admin changes the door

The Settings and Users screens are the [admin catalog](journeys-admin.md#project-settings). Here the setting is arranged for the journey, and the visitor walks the result.

35. **Public becomes invite-only.** A signed-in stranger with no participant row gets Share Profile and Request Access. Someone who already joined while the project was public has an unapproved participant row, so they see the awaiting-approval gate and appear on Access Requests. An approved participant still opens the map.
36. **Invite-only becomes admins-only.** A participant who is not an admin loses the map. A pending requester loses the request button and sees Admins Only and the Contact button. The Access Requests tab is hidden because the project is no longer invite-only. The administrator still opens the map.
37. **Admins-only becomes public.** The stranger's direct link shows the map again. Sign in is still available.
38. **Unlisting.** An invite-only project that becomes unlisted disappears from a stranger's `/projects` and stays on the approved participant's list. A public project cannot be unlisted, and it stays on the list.
39. **Promotion opens an admins-only project.** A signed-in person who was stopped by the admins-only gate, after they are made an administrator, opens the map from the same link.
40. **Admin-area link.** A direct link under `/:slug/admin`, and the survey editor and basemap editor, stays on that URL. It does not send the visitor to the project homepage, and it does not show an error toast. On a public project an anonymous visitor sees Admins Only and Sign in. Signing in returns to that same URL, including a `layerLink` or other query. A signed-in person who is not an administrator sees Admins Only and the contact email, with no Sign in button and no request-access button. On a private project an anonymous visitor sees the invitation screen, and a participant who is not an administrator sees Admins Only. On an invite-only project a signed-in stranger sees Share Profile and Request Access. An unknown slug says the project was not found. Reloading after the session is cleared shows the sign-in screen on the same admin URL. An administrator opens the page. An administrator who has not shared a profile is still asked to join, which is item 14. *Covered: `tests/admin-access.spec.ts` and `tests/admin.spec.ts`. The profile prompt is `tests/access-inbound.spec.ts`. Smoke checks the public anonymous door and the private participant door.*

---

## Sign in and sign out

Intent: the project toolbar shows who is here. Signing out returns to a listed public project. A project an anonymous visitor cannot open returns them to the site root. These journeys wait for the map to load. Tag: `@session`.

1. An anonymous visitor sees Sign In on the toolbar. A signed-in person sees their name when the toolbar is expanded. Signing out of a listed public project returns them to that project. Signing out of a project they could not open anonymously returns them to the site root. *Covered: `tests/session.spec.ts`.*

---

## Project map shell

Intent: the toolbar, legend, and map chrome a participant uses. These journeys wait for the map to load. Tag: `@map`.

### Toolbar

1. With the mini sidebar open, it offers About, Maps, Overlay Layers, Sketches, and Discussion Forums. Expanding it shows the project name beside those labels. *Covered: `tests/map-shell.spec.ts`.*
2. Collapsing the sidebar leaves the icon buttons. The map stays loaded. *Covered.*
3. About is absent when the about page is turned off. Maps is still there. *Covered.*
4. When sketches, forums, or overlays are hidden for the project, those buttons are gone. The test sets the flags itself. *Covered.*
5. User Guide opens the SeaSketch user guide in a new tab. When the project has a custom documentation link, that address opens instead. *Covered.*
6. The expanded footer links to Terms of Use, offers Contact Us with the project's contact email, and links to Accessibility. The SeaSketch logo returns to the homepage. *Covered.*
7. Accessibility opens the statement in the sidebar, including accessibility@seasketch.org. *Covered.*
8. The expanded footer shows the client build id. *Covered. This is the `REACT_APP_*` check in the [bundler-risk index](journeys.md#bundler-risk-index).*

### Map controls

1. Zoom in and zoom out change the map's zoom. The map stays loaded. *Covered.*
2. After the map is rotated, the compass resets it to north. *Covered.*
3. Reset view in Map settings returns the map to the project's extent. *Covered.*
4. Show scale bar adds the scale control at the bottom of the map. Turning it off removes the control. The map stays loaded. *Covered.*
5. Show coordinates displays longitude and latitude, and the numbers follow the pointer. Turning it off removes the readout. *Covered.*
6. The scale and coordinate choices are still in effect after a reload. *Covered.*
7. A project set to show the scale bar by default shows it for a visitor who has no saved choice. A project whose default is off does not. *Covered.*
8. Measure lets the visitor click a line on the map and shows the length in kilometers. Choosing miles updates the number. Closing Measure removes the line and the readout. *Covered.*
9. Map settings includes Create Map Bookmark. *Covered: `tests/map-view-bookmarks.spec.ts`.*

### Legend

1. Turning a layer on lists it in the legend. Hiding the legend removes the panel, and showing it again lists the same layer. *Covered.*
2. A project set to show the legend by default opens with the legend visible when a layer is on and the visitor has no saved legend state. Otherwise the legend starts collapsed. *Covered.*

### Bookmark on the map

1. Clicking a map bookmark that was posted in a forum moves the map to that center, zoom, and basemap, and a banner says the bookmark is shown. *Covered.* The screenshot itself stays in `tests/map-bookmarks.spec.ts`.
2. Create Map Bookmark, in Map settings, saves the current basemap, layers, and camera. The card names who saved it and the date, and says what sharing the link does. Layers and the view details (basemap, extent, zoom) sit in collapsed sections. Sketches and unsaved drawings are left out of the preview and the saved image. When sketches are on screen, the card says they are private to the account and are not included. The copyable link sits in a read-only field with the copy button inside it, and copying confirms with a note above that button. Opening that link shows the same card without the sharing sentence, and Display on the map sits on the preview. A forum bookmark uses that same author line and links to the topic it was posted in. *Covered: `tests/map-view-bookmarks.spec.ts` and `tests/map-bookmarks.spec.ts`.*

---

## Overlay layers

Intent: the published table of contents on the map. Draft editing, cartography, and publish are in the [admin catalog](journeys-admin.md#data-layers). Tag: `@overlays`.

1. An anonymous user opens Overlay Layers and sees the public Geography layers folder. Expanding it lists Exclusive Economic Zone, Land, and Territorial Seas. *Covered: `tests/overlays.spec.ts`.*
2. Checking Exclusive Economic Zone turns that layer on. The legend lists it. Unchecking removes it from the legend. *Covered.*
3. Right-clicking Exclusive Economic Zone → View metadata opens a modal whose body includes the Marine Regions citation. *Covered.*
4. Typing "Territorial" into layer search leaves Territorial Seas visible and hides Land. *Covered.*
5. Opacity on a visible layer changes the legend control and the map paint.
6. **bundler-risk.** Zoom to a layer whose bounds match the project region flies the map to those bounds.
7. When download is enabled on a layer, Data download offers the hosted file and the browser receives bytes from the local uploads or tiles host, not from production.
8. A click on a vector layer with a popup template shows attributes. A transparent raster pixel does not.
9. Optional layers stay off until checked. A folder of optional layers can be toggled together.
10. A temporal overlay exposes the time slider. Changing the year requests a different raster or vector source.
11. A data-table query from the map or legend returns rows from the local tiles host. The import and column editor are admin.

---

## Basemaps

Intent: choosing a basemap on the project map. Adding and editing basemaps is admin. Tag: `@basemaps`.

1. An anonymous user opens Maps and sees Light and Satellite. Light is active. *Covered: `tests/basemaps.spec.ts`.*
2. Choosing Satellite switches the basemap. The map stays loaded and the stylesheet includes Mapbox satellite raster tiles. *Covered.*
3. When a Google basemap is configured, a participant can select it and the map loads Google tiles (using the local session the snapshot refresh queued).

---

## Language and about

Intent: a visitor reads the project in another language and can open the about page. Editing the about body is admin. Tag: `@language`.

1. An anonymous user opens the project menu, chooses Samoan, and the sidebar reads Fa'atalanoaga Lautele for Discussion Forums. English restores Discussion Forums. *Covered: `tests/language.spec.ts`.*
2. Translated project name and description appear in the listing and on the about page when that language is selected.
3. A visitor opens `/:slug/app/about` and sees the published about body.

---

## Sketching tools

Intent: participants digitize and manage sketches that represent features such as Marine Protected Areas. Geometry is clipped to the planning geography. They see a sketching tools area in the sidebar, listing their sketches and each sketch class they may digitize. Defining a sketch class is admin. Reports they open from a sketch are the next section. Tag: `@sketching`.

1. A signed-out visitor who opens Sketching is asked to sign in. There is no create menu.
2. A signed-in non-participant is asked to join before they can digitize.
3. A participant sees each available sketch class in a create dropdown, and a list of their sketches and folders.
4. A participant creates a new MPA (polygon) sketch, digitizes a polygon that is then clipped to the planning geography with land removed, fills Name in the attribute form, saves, and the sketch appears in their list. *A drawn polygon with clipping is exercised in `tests/local-reports.spec.ts`. The attribute form and sidebar listing are not the point of that journey.*
5. Saving without a required attribute stays on the editor and marks the field invalid.
6. Invalid geometry (self-intersection) is rejected or offered for delete, and a valid polygon can be drawn afterward.
7. Edit opens the same sketch, the vertex can be moved, and save updates the shape on the map.
8. Delete asks for confirmation and removes the sketch from the list and the map.
9. Copy duplicates a sketch into the same parent. The copy can be renamed.
10. Export as GeoJSON downloads a file for that sketch.
11. Zoom to flies the map to the sketch bounds.
12. Checking a sketch in the tree shows it on the map. Unchecking hides it.
13. Sketches can be organized into folders, including a folder inside a folder. Create-in-folder puts a new sketch in the selected folder.
14. Drag-and-drop (or move) from one folder to another updates the tree and keeps the sketch visible.
15. Rename folder changes the label in the tree.
16. A **collection** sketch class creates a parent with no drawn geometry. Child polygons can be added inside it and the collection appears as a group in the tree.
17. A **point** sketch class places a point. A **linestring** sketch class draws a line. Both save and list like polygons.
18. A **choose-feature** sketch class picks an existing planning-unit or overlay feature instead of freehand drawing.
19. A **filtered planning units** sketch class uses the filter UI and reports a count of selected units.
20. Filter controls configured on the class appear on the participant editor and change the selected-unit count. The admin Filter tab is not this journey.
21. Shared-in-forum sketches are read-only in the tree. Copy from shared puts a copy in the participant's own list.
22. View Reports on a saved MPA opens the report window with at least the size sentence. *Covered in spirit by `tests/local-reports.spec.ts`.*

---

## Forums

Intent: reading and posting in a project forum, including map bookmarks. Creating a forum and setting who may see it is admin. Tag: `@forums`.

1. An anonymous visitor can open Public Forum, read Welcome to the project, sees a sign-in prompt, and has no reply form. *Covered: `tests/forums.spec.ts`.*
2. A signed-in non-participant is asked to join. After join they can reply. *Covered.*
3. **bundler-risk.** Typing a reply in the ProseMirror editor, submitting, and seeing that reply in the thread. *Covered.*
4. **bundler-risk.** Share → Map Bookmark captures a client thumbnail. Posting shows it. The info button shows the large screenshot from the local screenshotter, names who saved it, and links to the topic. *Covered: `tests/map-bookmarks.spec.ts`.*
5. Post a topic: a normal title posts. Eighty emoji is allowed. Eighty-one characters show the limit and disable Post New Topic. Empty title and empty message each ask for content. *Covered: `tests/topic-title.spec.ts`.*
6. A participant who is in the group a forum is limited to can see that forum. A participant who is not in the group cannot. *Group visibility on `e2e-private` is also part of smoke. This journey is the end-user check beyond smoke, arranged without the admin form.*
7. Attach a file to a post. The attachment is downloadable from the local file-uploads bucket. *Covered: `tests/forum-attachments.spec.ts`.*
8. Share sketches into a forum post. A reader can copy them into their own sketch list.

---

## Surveys

Intent: taking a published survey, including spatial questions. Building the form is admin. Offline taking is under [Offline](#offline). Tag: `@surveys`.

1. An anonymous visitor completes the Maldives Ocean Use Survey: two sectors, Finish Sector between them, Next sector to move, then submit. *Covered: `tests/survey.spec.ts`.*
2. Palawan Coral Restoration Survey: the first visit starts drawing without a sector picker. Coming back shows the sector list with the area count. *Covered.*
3. Practice mode (`/.../practice`) does not write a submitted response.
4. A survey that requires email or name will not advance until those are provided. Skip is offered where the form allows it.
5. Consent records an accepted version. Declining blocks submit.
6. Multiple choice (single and multi-select), short text, textarea, number, rating, yes/no, combo box, matrix, and demographic choice each store an answer on submit. Browsing the response grid is admin.
7. Facilitated / group response collects facilitator name and participant count.
8. Invalid polygon on a spatial question can be deleted. A second shape can be added to the same sector.
9. Basemap selector, scale bar, and focus on location work on a spatial question.
10. A disabled (draft) survey cannot be started by an anonymous visitor.
11. A respondent who follows a survey invite email in `e2e-emails/` can open that survey. An uninvited visitor is refused when the survey is invite-only.
12. When a question has a translation, choosing that language shows the translated label.
13. An anonymous visitor completes the Maldives Ocean Use Survey at phone (`390×844`) and portrait-tablet (`820×1180`) viewports, navigating every step, sector drawing, map settings, feature attributes, shape review, and submission via the on-screen controls. *Covered: `tests/survey.spec.ts`.*

---

## Reports

Intent: what a participant sees after digitizing, or when they open a published report. Cards may be seeded with SQL. Inserting cards in the editor is admin. Numeric accuracy stays in unit tests. Tag: `@reports`.

1. **bundler-risk.** A drawn sketch shows size and overlay-overlap sentences computed by local workers, including a mix of a production EEZ and locally uploaded layers. *Covered: `tests/local-reports.spec.ts`.*
2. Opening a second sketch's report replaces the first. Closing the report removes report layers from the main map.
3. Print report (or Print on a card) expands collapsed collection rows and details blocks.
4. CSV/JSON export from a table widget downloads a file whose columns match the on-screen table.
5. Show on main map from a distance widget puts the route on the project map. Remove from main map clears it.
6. Collection reports group child sketches. Expanding a row shows per-child metrics.
7. Geography size, feature count, presence, feature list, column statistics, raster band statistics, class composition, histograms, time series, intersecting features, sketch attributes table, and MPA guide cards each render with fixture layers. One journey per card type is enough.
8. Distance to shore and distance to port render a map and a number on a clipped sketch.
9. The fuel-assumptions tab on a distance-to-point map shows a one-way cost from the published defaults.

---

## Offline

Intent: a participant still has the map and can take a survey with the network down. **Do not farm these until the downstream plan in the [catalog index](journeys.md) exists.** Tag: `@offline`. **bundler-risk** if offline surveys remain a supported feature. If they do not, record the drop in the index and delete the Workbox plugin with Create React App. Admin tile packages are in the [admin catalog](journeys-admin.md#offline-tile-packages).

1. A signed-in user opens project cache settings (`/:slug/app/settings`) and sees data-caching level and basemap download when offline support is enabled for the project.
2. After caching, going offline still opens the project map from the service worker (basemap and a cached overlay).
3. `/account-settings` shows the same cache controls for the signed-in user.
4. The offline homepage overlay lists cached projects and surveys.
5. A published survey can be cached, taken offline, and the answers queue locally.
6. `/submit-offline-surveys` submits the queue when the browser is back online, and the response is stored.

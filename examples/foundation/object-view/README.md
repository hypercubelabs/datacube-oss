# Collection item view (DAT-127)

Use the fictional foundation sample in a prepared installation with two authorized sessions and a restricted test identity. Installation and updates on port 8470 are separate operations. This walkthrough leaves the environment lifecycle to its operator.

## Prepare the data and layout

1. Load `units.csv`, `collection.csv` and `loans.csv` through the [main walkthrough](../README.md). In Ontology Manager, link **Loan (example)** to **Collection item (example)** with API name `item`, foreign key `item_id` and cardinality one. Use **Item** as the display name and **Loans** as the inverse. In Explorer, confirm that EX-I001 has loan EX-L001 and that items without loans display an empty list.
2. In Catalog, upload a **fictional** PNG or JPEG up to 16 MiB to an authorized Volume. Add a Media operational property called `photo` to the item using that Volume. Use a published Action with the media picker to assign the file to `photo`. Never paste a public URL, a local file path or hand-written JSON. The sample contains no real photographs of people or collections.
3. Open item EX-I001 and choose **Customize view** from the record menu. Add the tabs and widgets below.

| Tab | Widget | Configuration |
|---|---|---|
| Overview | Properties | Item properties |
| Photos | Image | `photo` |
| Loans | Linked objects | Incoming **Loan → Item** relationship |
| Comments | Comments | Object discussion |

## Verify publication and content

1. Rename or move a tab and move or remove a widget. Click **Cancel** and reopen the view. The published version should be unchanged. Repeat the changes and click **Save & publish**. Reload and open another item in a second session. The entire type shares the same tabs and settings, while each object displays its own data.
2. In **Photos**, use **Load image**. The service checks current Volume read access, MIME type, file signature and the SHA-256 in the object reference. Replacing a file must prevent it from appearing as the original photo. If the object has no assigned file, the view should say so. This version previews PNG, JPEG, GIF and WebP. Find other attachments in Catalog.
3. In **Loans**, verify the title or ID, visible fields and link attributes. If another page exists, select **Load more linked objects**. Treat the loaded page as a subset. Denied requests must display an error or unavailable state without revealing target fields.
4. Use the header's **Comments** button to create a comment. Reply, edit your text, resolve and reopen the thread, and delete a message. The tab widget and header helper should show the same threads. Deleted text must stay hidden even after replaying a request. Comments are shared at object level. Mentioning a field manually in a comment provides no field-level confidentiality.

## Verify access and concurrent changes

1. As another user, try to edit someone else's comment. The API must reject the edit. Readers who lose access to the object, belong to another tenant or workspace, or can see only another object through a row filter must receive neither threads nor counts. Authorized managers can moderate according to the API's current permissions.
2. Edit the same version in two sessions. Publish from the first, then try the second. Only one publication should succeed. The second session should receive a conflict and retain its preview for review. Cancel and reload to recover the current version. Revoke read access to a property or link in the layout and check that partial republication is blocked, preserving hidden settings.
3. As an authorized user, remove a property or relationship used in the layout. The affected widget must stop exposing content. The owner should be able to repair the layout by removing the widget. A ledger-confirmed source deletion also permits repair. An existing source with no access grant remains protected. Navigate rapidly between objects and verify that previous text, counts and thumbnails clear.

## Limits and evidence

The layout accepts 12 tabs, 30 widgets per tab and up to 100 widgets total. Widget titles allow up to 256 characters and tab names up to 128. Widgets can span half or all of the page width. Unpublished edits live in memory. The view imports no prototype or localStorage data. Containers, configurable panels, profiles, object event history and demo widgets remain outside this scope.

Browser verification is pending until the walkthrough has recorded evidence. Automated tests cover the contract, CAS, ACL/RLS, comment replay and image preview integrity. They leave the installation walkthrough as a separate check.

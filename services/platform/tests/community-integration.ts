import {
  base,
  call,
  cleanCommunityFixtures,
  createUser,
  ensure,
  localHandler,
  posts,
} from "./community-fixture.ts";

const publish = localHandler("publish");
const interact = localHandler("interactions");
const signer = localHandler("media");
const sign = (id: string, session?: string) =>
  signer(session, undefined, "/?id=" + id);

const jpeg =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAOABIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDqPEGr39rrdxDB4u0TT4124trq4jWRPlB5BUnnr9CKW0i8ZX9sl1ZeI9MuYHzslh2ujYODgiPB5BFX9W+HvhbXNSl1LUtL8+6mx5kn2iVc4AUcKwHQCtjSdJsdD02LTdNg8i1h3eXHvZsZJY8sSepNaqT7Gbgn1ZcoooqCz//Z";

try {
  const author = await createUser("合成作者");
  const reader = await createUser("合成读者");
  const rules = await publish(author.session, { operation: "rules" });
  ensure(
    rules.ok && (await rules.json()).agreed === false,
    "First publish must require community consent",
  );
  const submission = {
    request_id: crypto.randomUUID(),
    post_id: null,
    previous_edit: null,
    title: "云杉科技合成面试",
    body: "这条合成帖子用于验证图片和权限。",
    tags: ["云杉科技"],
    images: [{ image: jpeg, thumbnail: jpeg }],
    agreed_version: "community-rules-v1",
  };
  const first = await publish(author.session, {
    operation: "save",
    submission,
  });
  ensure(first.ok, "Could not publish processed JPEG (" + first.status + ")");
  const { id } = await first.json();
  posts.push(id);
  const repeated = await publish(author.session, {
    operation: "save",
    submission,
  });
  ensure(
    repeated.ok && (await repeated.json()).id === id,
    "The same confirmation must produce a single post",
  );
  const duplicate = await publish(author.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
    },
  });
  ensure(
    duplicate.status === 409 &&
      (await duplicate.json()).error === "duplicate_post",
    "A new request with identical content was not rejected",
  );

  const anonymous = await call("/rest/v1/rpc/platform_community_detail", {
    write: { target: id },
  });
  ensure(!anonymous.ok, "Guest read the selected full post by ID");
  const detail = await call("/rest/v1/rpc/platform_community_detail", {
    session: reader.session,
    write: { target: id },
  });
  ensure(detail.ok, "Member detail read failed");
  const visible = await detail.json();
  const image = visible.images[0] as string;
  ensure(
    visible.body === submission.body && visible.can_edit === false &&
      visible.images.length === 1,
    "Published detail or author permissions are incorrect",
  );
  const preview = await call("/rest/v1/rpc/platform_community_preview", {
    write: {},
  });
  ensure(
    preview.ok &&
      (await preview.json()).items.some((item: { id: string }) =>
        item.id === id
      ),
    "New public post missing from the fixed guest preview",
  );
  const thumbnail = await call(
    "/rest/v1/rpc/platform_community_preview_image",
    { write: { target: image } },
  );
  ensure(
    thumbnail.ok && await thumbnail.json() === jpeg,
    "Guest thumbnail did not match the processed copy",
  );
  ensure(
    (await sign(image)).status === 401,
    "Guest could sign full-size media",
  );
  const signed = await sign(image, reader.session);
  const fullPath = (await signed.json()).path;
  ensure(
    signed.ok && typeof fullPath === "string",
    "Member could not sign visible media",
  );
  const downloaded = await fetch(base + fullPath);
  ensure(
    downloaded.ok &&
      btoa(
          String.fromCharCode(
            ...new Uint8Array(await downloaded.arrayBuffer()),
          ),
        ) === jpeg,
    "Storage did not return the confirmed JPEG",
  );

  const block = { operation: "block", profile_id: reader.id };
  ensure(
    (await interact(author.session, { ...block, active: true })).ok,
    "Test block failed",
  );
  ensure(
    (await sign(image, reader.session)).status === 404,
    "A blocked viewer obtained a full image link",
  );
  for (
    const entry of [
      "platform_community_image",
      "platform_community_preview_image",
    ]
  ) {
    const imageResult = await call("/rest/v1/rpc/" + entry, {
      session: reader.session,
      write: { target: image },
    });
    ensure(
      imageResult.ok && await imageResult.json() === null,
      "A blocked viewer received thumbnail bytes",
    );
  }
  const hiddenPreview = await call("/rest/v1/rpc/platform_community_preview", {
    session: reader.session,
    write: {},
  });
  ensure(
    hiddenPreview.ok &&
      !(await hiddenPreview.json()).items.some((post: { id: string }) =>
        post.id === id
      ),
    "A signed-in viewer bypassed blocking through the guest preview RPC",
  );
  const guestAfterBlock = await call(
    "/rest/v1/rpc/platform_community_preview",
    { write: {} },
  );
  ensure(
    guestAfterBlock.ok &&
      (await guestAfterBlock.json()).items.some((post: { id: string }) =>
        post.id === id
      ),
    "Blocking changed public guest previews",
  );
  ensure(
    (await sign(image, author.session)).ok,
    "Blocking hid the author's own media",
  );
  ensure(
    (await interact(author.session, { ...block, active: false })).ok &&
      (await sign(image, reader.session)).ok,
    "Unblocking did not restore permitted media access",
  );

  const otherEdit = await publish(reader.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
      post_id: id,
      previous_edit: visible.edited_at,
      body: "合成读者尝试编辑。",
      images: [{ keep: image }],
    },
  });
  ensure(otherEdit.status === 404, "Another reader changed the post");
  const revised = await publish(author.session, {
    operation: "save",
    submission: {
      ...submission,
      request_id: crypto.randomUUID(),
      post_id: id,
      previous_edit: visible.edited_at,
      body: "作者更新了合成正文。",
      images: [{ keep: image }],
    },
  });
  ensure(revised.ok, "Author edit failed");
  const after = await (await call("/rest/v1/rpc/platform_community_detail", {
    session: author.session,
    write: { target: id },
  })).json();
  ensure(
    after.created_at === visible.created_at && after.edited_at &&
      after.images[0] === image,
    "Edit changed the publication date or lost the kept image",
  );

  ensure(
    (await publish(reader.session, { operation: "delete", post_id: id }))
      .status === 404,
    "Another reader could delete the post",
  );
  ensure(
    (await publish(author.session, { operation: "delete", post_id: id })).ok,
    "Author could not delete the post",
  );
  ensure(
    (await sign(image, reader.session)).status === 404,
    "Deleted image can still be signed",
  );
  ensure(
    !(await call(fullPath)).ok,
    "Deleted file still exists in private Storage",
  );
  console.log(
    "Community access, publish, upload, retry, edit and delete passed against local Supabase.",
  );
} finally {
  await cleanCommunityFixtures();
}

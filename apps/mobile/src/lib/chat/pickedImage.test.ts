/**
 * Tests of the type and the name a picked photo is sent with. The picker
 * reports the original while handing over a converted copy, and Android and
 * iPhones convert differently.
 */

import { beforeEach, expect, it, vi } from "vitest";
import { pickedImage } from "./pickedImage";

// The system can be changed by a test, because it decides how far a copy's name
// can be believed.
const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({ Platform: platform }));

beforeEach(() => {
  platform.OS = "android";
});

/**
 * The start of a copy's address, with a name like those the picker makes up.
 */
const cache = "file:///cache/ImagePicker/5a5edbc3";

/**
 * A HEIC photo can arrive as a JPEG under its old name and type. Sent that way,
 * the server would refuse it or fail to read it.
 */
it("names a converted photo after what the picker made of it", () => {
  // Arrange, Act and Assert: the copy is a .jpeg while both reports say HEIC.
  // The result follows the copy in the type and in the name, so changing only
  // one of them fails.
  expect(
    pickedImage({ uri: `${cache}.jpeg`, fileName: "20261228_1915.heic", mimeType: "image/heic" }),
  ).toEqual({ uri: `${cache}.jpeg`, name: "20261228_1915.jpg", type: "image/jpeg" });
});

/**
 * The counterpart: a name that already fits stays, down to its capital letters.
 * Replacing the extension always would pass the test above.
 */
it("keeps the name of a photo that was not converted", () => {
  // Arrange, Act and Assert: ".JPG" and ".jpeg" are the same type although the
  // texts differ.
  expect(
    pickedImage({ uri: `${cache}.jpeg`, fileName: "IMG 1.JPG", mimeType: "image/jpeg" }),
  ).toEqual({ uri: `${cache}.jpeg`, name: "IMG 1.JPG", type: "image/jpeg" });
  // Arrange, Act and Assert: without any report from the picker, the copy gives
  // the name and the type.
  expect(pickedImage({ uri: `${cache}.png` })).toMatchObject({
    name: "5a5edbc3.png",
    type: "image/png",
  });
});

/**
 * Some apps hand over an address without a file name. Guessing JPEG there would
 * send a WebP under the wrong type.
 */
it("believes the picker when the copy's name says nothing", () => {
  // Arrange, Act and Assert: the address has no extension at all, so the
  // picker's name and type go through unchanged.
  expect(
    pickedImage({ uri: "content://media/1234", fileName: "a.webp", mimeType: "image/webp" }),
  ).toEqual({ uri: "content://media/1234", name: "a.webp", type: "image/webp" });
});

// On Android, a copy called .webp, .gif or .bmp holds a JPEG. Believing its
// name would send bytes that don't fit the type. BMP isn't in the table of
// types, so it also shows that the rule comes before the table.
it.each(["webp", "gif", "bmp"])("sends Android's JPEG copy of a .%s photo as a JPEG", (extension) => {
  // Arrange: name, copy and type all agree with each other and are all wrong.
  const uri = `${cache}.${extension}`;

  // Act and Assert: it is sent as a JPEG, under a name that says so.
  expect(
    pickedImage({ uri, fileName: `a.${extension}`, mimeType: `image/${extension}` }),
  ).toEqual({ uri, name: "a.jpg", type: "image/jpeg" });
});

/**
 * The rule above holds for Android only. Applied to an iPhone, it would call a
 * real WebP a JPEG.
 */
it("believes the extension of an iPhone's copy", () => {
  // Arrange: the same .webp copy as above, but on an iPhone.
  platform.OS = "ios";
  const uri = `${cache}.webp`;

  // Act and Assert: it stays a WebP, with its name.
  expect(pickedImage({ uri, fileName: "a.webp", mimeType: "image/webp" })).toEqual({
    uri,
    name: "a.webp",
    type: "image/webp",
  });
});

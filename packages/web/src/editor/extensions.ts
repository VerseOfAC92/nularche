// Editörün Shard (blok) türleri: hem uygulama hem gidiş-dönüş testleri bu listeyi kullanır.

import type { Extensions } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Highlight } from "@tiptap/extension-highlight";
import { Image } from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Color } from "@tiptap/extension-text-style";
import { Focus, Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { common, createLowlight } from "lowlight";
import { Callout, MdDetails, MdTable, MdDetailsContent, MdDetailsSummary, MdTextStyle } from "./markdown-extensions.ts";
import { VideoNode } from "./video/VideoNode.tsx";
import { t } from "../i18n/index.ts";
import { InlineDatabase } from "../database/InlineDatabase.tsx";
import { AudioBlock, DrawingBlock } from "./media-nodes.tsx";
import { FootnoteDef, FootnoteRef, MathBlock, MathInline, VaultTools, WikiLink } from "./linked-nodes.tsx";
import {
  BlockStyle,
  DashedBulletList,
  FindReplace,
  HeadingFold,
  MathResults,
  MdHeading,
  MdParagraph,
  Subscript,
  Superscript,
  TagHighlight,
  TaskTools,
} from "./notes-extensions.ts";
import { StudioMarks } from "../studio/editor-plugins.ts";
import { BlockIds } from "./block-refs.ts";
import { Citation } from "./citation-node.tsx";

export const lowlight = createLowlight(common);


export function buildExtensions(options: { placeholder?: string } = {}): Extensions {
  return [
    StarterKit.configure({
      codeBlock: false,
      paragraph: false,
      heading: false,
      bulletList: false,
      link: { openOnClick: false, autolink: true, linkOnPaste: true },
    }),
    MdParagraph,
    MdHeading,
    DashedBulletList,
    BlockStyle,
    Superscript,
    Subscript,
    CodeBlockLowlight.configure({ lowlight }),
    TaskList,
    TaskItem.configure({ nested: true }),
    // Tablo, sütun genişliklerini de saklayan MdTable'dır (markdown-extensions.ts).
    TableKit.configure({ table: false }),
    MdTable.configure({ resizable: true }),
    Image.configure({ inline: false }),
    Highlight,
    MdTextStyle,
    Color,
    Callout,
    MdDetails.configure({ persist: true }),
    MdDetailsSummary,
    MdDetailsContent,
    VideoNode,
    InlineDatabase,
    AudioBlock,
    DrawingBlock,
    WikiLink,
    FootnoteRef,
    FootnoteDef,
    MathInline,
    MathBlock,
    VaultTools,
    TagHighlight,
    BlockIds,
    Citation,
    HeadingFold,
    FindReplace,
    TaskTools,
    MathResults,
    StudioMarks,
    Focus.configure({ className: "has-focus", mode: "shallowest" }),
    Placeholder.configure({
      includeChildren: true,
      // Yazı yönergesi yalnızca tamamen boş notta görünür (styles.css: kökün tek boş paragrafı); tablo hücreleri ve
      // yazarken açılan yeni satırlarda gösterilmez. Eklenti, karar verirken belgenin önceki hâlini gördüğü için
      // görünürlük burada değil CSS'te belirlenir.
      placeholder: ({ node }) => (node.type.name === "detailsSummary" ? t("ed.summaryPlaceholder") : (options.placeholder ?? "")),
    }),
    Markdown.configure({ markedOptions: { gfm: true } }),
  ];
}

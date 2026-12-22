// Rich-text editor for email (Inbox reply, compose, mailbox signatures). TipTap 3.
// Produces HTML; the server cleans it (lib/email/html.ts cleanComposedHtml) and adds email-safe inline styles,
// so the toolbar only offers what that allowlist keeps: bold, italic, underline, strike, headings 2–3, lists,
// quote, code, links. No images (attachments are part 4).

import { useEffect, useRef } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';

/** True when the editor HTML has no text (e.g. "<p></p>"). */
export function isBlankHtml(html: string): boolean {
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00a0/g, ' ').trim() === '';
}

export default function RichEditor({ value, onChange, placeholder, minHeight = 140, maxHeight, autoFocus, onSubmit, compact }: {
  /** HTML. Changing it from outside (e.g. "" after sending) replaces the content */
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  /** Scrolls inside past this height */
  maxHeight?: number;
  autoFocus?: boolean;
  /** Ctrl/⌘ + Enter */
  onSubmit?: () => void;
  /** Fewer tools (signatures) */
  compact?: boolean;
}) {
  const emitted = useRef(value);
  const submit = useRef(onSubmit);
  submit.current = onSubmit;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https', protocols: ['mailto'] },
      }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
    ],
    content: value,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      handleKeyDown: (_view, event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && submit.current) {
          submit.current();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => {
      const html = e.isEmpty ? '' : e.getHTML();
      emitted.current = html;
      onChange(html);
    },
  });

  // Outside changes (cleared after send, a signature loaded) replace the content; our own echoes don't
  useEffect(() => {
    if (!editor || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(value || '', { emitUpdate: false });
  }, [editor, value]);

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => e ? {
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'),
      h2: e.isActive('heading', { level: 2 }), h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'), quote: e.isActive('blockquote'),
      code: e.isActive('code'), link: e.isActive('link'),
    } : null,
  });

  if (!editor) return null;

  function editLink() {
    const current = (editor!.getAttributes('link').href as string | undefined) ?? '';
    const href = window.prompt('Link address (leave empty to remove the link)', current || 'https://');
    if (href === null) return;
    const chain = editor!.chain().focus().extendMarkRange('link');
    if (!href.trim() || href.trim() === 'https://') chain.unsetLink().run();
    else chain.setLink({ href: href.trim() }).run();
  }

  const c = () => editor!.chain().focus();
  const tool = (label: React.ReactNode, title: string, active: boolean | undefined, run: () => void) => (
    <button type="button" className={`aa-tool${active ? ' is-active' : ''}`} title={title}
      onMouseDown={(e) => e.preventDefault()} onClick={run}>{label}</button>
  );

  return (
    <div className="aa-editor" style={styles.wrap}>
      <div style={styles.toolbar}>
        {tool(<b>B</b>, 'Bold (Ctrl+B)', state?.bold, () => c().toggleBold().run())}
        {tool(<i>I</i>, 'Italic (Ctrl+I)', state?.italic, () => c().toggleItalic().run())}
        {tool(<u>U</u>, 'Underline (Ctrl+U)', state?.underline, () => c().toggleUnderline().run())}
        {!compact && tool(<s>S</s>, 'Strikethrough', state?.strike, () => c().toggleStrike().run())}
        <span style={styles.sep} />
        {tool('🔗', state?.link ? 'Edit or remove link' : 'Add link (select text first)', state?.link, editLink)}
        {!compact && (
          <>
            <span style={styles.sep} />
            {tool('H', 'Heading', state?.h2, () => c().toggleHeading({ level: 2 }).run())}
            {tool(<span style={{ fontSize: '0.72rem' }}>H</span>, 'Subheading', state?.h3, () => c().toggleHeading({ level: 3 }).run())}
            {tool('•', 'Bulleted list', state?.bullet, () => c().toggleBulletList().run())}
            {tool('1.', 'Numbered list', state?.ordered, () => c().toggleOrderedList().run())}
            {tool('❝', 'Quote', state?.quote, () => c().toggleBlockquote().run())}
            {tool(<code style={{ fontSize: '0.75rem' }}>{'<>'}</code>, 'Code', state?.code, () => c().toggleCode().run())}
            <span style={styles.sep} />
            {tool('⌫', 'Clear formatting', false, () => c().unsetAllMarks().clearNodes().run())}
          </>
        )}
      </div>
      <div style={{ ...styles.body, minHeight, maxHeight }} onClick={() => editor.commands.focus()}>
        <EditorContent editor={editor} style={{ minHeight: minHeight - 16 }} />
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { border: '1px solid #ddd', borderRadius: 4, background: 'white', display: 'flex', flexDirection: 'column' },
  toolbar: { display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', padding: '3px 4px', borderBottom: '1px solid #eee', background: '#fcfcfb', borderRadius: '4px 4px 0 0' },
  sep: { width: 1, height: 16, background: '#e5e5e5', margin: '0 4px' },
  body: { padding: '0.5rem 0.65rem', cursor: 'text', flex: 1, overflowY: 'auto' },
};

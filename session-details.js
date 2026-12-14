/**
 * Compact, model-free extraction of Session facts.
 *
 * The Host reads one stored Session log through `sessionQuery.readSession`;
 * this module turns its event stream into a small summary for the Session
 * details view. It never calls a model. Instruction files are parsed from the
 * durable `agent-instructions` context messages, while requirement-like
 * phrases are exact sentences selected by conservative cues from user
 * messages. Those phrases are quotes, not AI summaries.
 */

/** Maximum instruction files included in one response. */
const MAX_INSTRUCTION_FILES = 50
/** Maximum rules kept per instruction file. */
const MAX_RULES_PER_FILE = 80
/** Maximum rules kept across all instruction files. */
const MAX_TOTAL_RULES = 300
/** Maximum requirement candidates returned. */
const MAX_REQUIREMENTS = 100
/** Maximum distinct tool names returned. */
const MAX_TOOL_NAMES = 50
/** Maximum skills returned from the optional session catalogue. */
const MAX_SKILLS = 100
/** Maximum characters in one compact rule. */
const MAX_RULE_CHARS = 220
/** Maximum characters in one requirement snippet. */
const MAX_REQUIREMENT_CHARS = 240
/** Maximum characters in an instruction path. */
const MAX_PATH_CHARS = 260
/** Maximum characters in a skill description. */
const MAX_SKILL_DESCRIPTION_CHARS = 160
/** Exact prefixes of this plugin's own Git agent prompts. */
const OWN_PROMPT_PREFIXES = [
  'Git action requested from the Harness chat toolbar.',
  'Действие Git запущено кнопкой в окне чата Harness.',
  '这是从 Harness 聊天窗口的工具栏发起的 Git 操作。',
]
/** Generated instruction prose that is not part of an instruction file. */
const INSTRUCTION_BOILERPLATE = [
  '<system-reminder>',
  '</system-reminder>',
  '<\\/system-reminder>',
  'The following workspace instructions may be relevant to your work.',
  'These user-global instructions apply to all work.',
  'These instructions apply to work under',
  'Use them as guidance when relevant;',
  'They do not override system, developer, or direct user instructions.',
  'This file changed after it was loaded.',
  'The previously loaded instructions from this file no longer apply.',
  'Workspace instructions were omitted or truncated',
  'Workspace instruction budget',
]
/** A conservative word-level cue for requirement-like user text. */
const REQUIREMENT_CUE = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:'
  + 'всегда|никогда|обязательно|нужно|надо|необходимо|следует|прошу|просьба|'
  + 'должен|должна|должны|должно|'
  + 'требует|требую|требуется|требуют|требование|требования|важно|'
  + 'запомни|запомните|учти|учтите|учитывай|учитывайте|учитывать|впредь|постоянно|'
  + 'правило|правила|установка|установки|'
  + 'предпочтение|предпочтения|'
  + 'кажд(?:ое|ая|ый|ую|ые|ой|ого|ому|ым|ыми|ом)|'
  + 'хочу, чтобы|'
  + 'не забывай|не забудь|не забывайте|не делай|не коммить|не меняй|не удаляй|'
  + 'не пиши|не используй|не трогай|придерживайся|придерживайтесь|'
  + 'always|never|must|should|need to|needs to|require|requires|required|'
  + 'important|remember|make sure|don\\x27t|do not|avoid|prefer|rule|rules|'
  + 'preference|preferences|want you to|ensure|be sure to|keep in mind|kindly|please|'
  + 'each|every'
  + ')(?![\\p{L}\\p{N}_])',
  'iu',
)
/** Conservative CJK cues; these scripts do not use space-delimited words. */
const REQUIREMENT_CUE_CJK = /(?:必须|不要|别|总是|永远|记住|重要|每次|每个|始终|请|都要|务必|一定要|不得|一律|以后|之后|注意|建议|要求|需要|应该)/u
/** Slash-command prefix, which is handled by its own UI. */
const SLASH_COMMAND = /^\/[a-z][\w-]*(?:\s|$)/iu

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Flatten and bound one user-facing snippet.
 * @param value - raw text.
 * @param maxLength - maximum characters, including the appended ellipsis.
 * @returns compact single-line text.
 */
function compactText(value, maxLength) {
  let text = typeof value === 'string' ? value : ''
  text = text
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '')
    .split(/\n/u)
    .map(line => line.replace(/[^\S\n]+/gu, ' ').trim())
    .filter(line => line !== '')
    .join(' ')
  if (text === '') return ''
  return text.length > maxLength
    ? text.slice(0, Math.max(0, maxLength - 1)).trimEnd() + '…'
    : text
}

/**
 * Remove the small Markdown emphasis marks that are noise in a plain list.
 * @param value - one line or sentence.
 * @returns text without inline code ticks, bold markers, or link targets.
 */
function cleanInlineMarkdown(value) {
  return value
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/__([^_]+)__/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
}

/**
 * Extract text blocks from a durable message content array.
 * @param content - message content blocks.
 * @returns paragraphs joined by newlines.
 */
function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '')
    .filter(text => text !== '')
    .join('\n')
}

/** Count non-text blocks in one message. */
function attachmentCount(content) {
  if (!Array.isArray(content)) return 0
  let count = 0
  for (const block of content) {
    if (isRecord(block) && block.type !== 'text') count += 1
  }
  return count
}

/** Remove the optional host suffix from a rendered instruction heading. */
function instructionPath(raw) {
  return raw.replace(/\s+on host "(?:[^"\\]|\\.)*"$/u, '').trim()
}

/**
 * Classify one instruction scope key without importing the DSH package.
 * @param scope - instruction scope key (`directory\u0000candidate`).
 * @returns `'user'` for global scopes, otherwise `'project'`.
 */
function scopeKind(scope) {
  const directory = scope.split('\u0000')[0] ?? ''
  if (directory === 'user-global' || directory === 'agents-global') return 'user'
  if (directory === '.') return 'project'
  if (directory.startsWith('/') || directory.startsWith('\\\\') || /^[A-Za-z]:[\\/]/u.test(directory)) return 'user'
  return 'project'
}

/** Whether a rendered instruction line is generated scaffolding. */
function isInstructionBoilerplate(line) {
  const trimmed = line.trim()
  if (trimmed === '') return true
  return INSTRUCTION_BOILERPLATE.some(prefix => trimmed.startsWith(prefix))
}

/**
 * Parse rendered agent-instruction context into per-file sections.
 * Headers not named by the corresponding durable source changes are treated as
 * content, which avoids splitting on a file that merely quotes a header line.
 * @param text - rendered context text.
 * @param expectedPaths - display paths named by the source changes.
 * @returns sections in message order.
 */
function instructionSections(text, expectedPaths) {
  const sections = []
  let current = null
  const header = /^(Instructions from|Additional instructions from|Updated instructions from|Instructions removed):\s*(.*)$/u
  for (const line of text.split(/\r?\n/u)) {
    const match = header.exec(line.trim())
    if (match !== null) {
      const path = instructionPath(match[2])
      if (path !== '' && (expectedPaths.size === 0 || expectedPaths.has(path))) {
        current = { path, lines: [] }
        sections.push(current)
        continue
      }
    }
    if (current !== null) current.lines.push(line)
  }
  return sections
}

/**
 * Convert one instruction-file section into compact, unique rule lines.
 * @param lines - section content lines.
 * @returns up to {@link MAX_RULES_PER_FILE} rules and the full distinct count.
 */
function rulesFromLines(lines) {
  const rules = []
  const seen = new Set()
  let ruleCount = 0
  let inFence = false
  for (const raw of lines) {
    let line = raw.trim()
    if (line === '') continue
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (isInstructionBoilerplate(line)) continue
    if (/^#{1,6}\s/u.test(line)) continue
    if (/^(?:[-*_]\s*){3,}$/u.test(line)) continue
    line = line.replace(/^>\s?/u, '')
    line = line.replace(/^(?:[-*+]|\d+[.)])\s+/u, '')
    if (line === '') continue
    const rule = compactText(cleanInlineMarkdown(line), MAX_RULE_CHARS)
    if (rule === '') continue
    const key = rule.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    ruleCount += 1
    if (rules.length < MAX_RULES_PER_FILE) rules.push(rule)
  }
  return { rules, ruleCount }
}

/**
 * Apply one agent-instructions context message to the current file state.
 * @param files - mutable scope-to-file map.
 * @param data - message event data.
 */
function applyInstructionMessage(files, data) {
  const source = isRecord(data.source) ? data.source : {}
  if (source.kind !== 'agent-instructions') return
  if (source.baseline === true) files.clear()
  const changes = Array.isArray(source.changes) ? source.changes.filter(isRecord) : []
  const expectedPaths = new Set(
    changes
      .map(change => typeof change.path === 'string' ? change.path.trim() : '')
      .filter(path => path !== ''),
  )
  const sections = instructionSections(textOfContent(data.content), expectedPaths)
  const sectionsByPath = new Map()
  for (const section of sections) {
    if (!sectionsByPath.has(section.path)) sectionsByPath.set(section.path, section)
  }
  for (let index = 0; index < changes.length; index += 1) {
    const change = changes[index]
    const action = change.action
    const scope = typeof change.scope === 'string' ? change.scope : ''
    const path = typeof change.path === 'string' ? change.path.trim() : ''
    if (scope === '' || path === '') continue
    if (action === 'remove') {
      files.delete(scope)
      continue
    }
    if (action !== 'set' && action !== 'replace') continue
    const section = sections.length === changes.length
      ? sections[index]
      : sectionsByPath.get(path)
    if (section === undefined) continue
    const { rules, ruleCount } = rulesFromLines(section.lines)
    files.set(scope, {
      path: compactText(path, MAX_PATH_CHARS),
      scopeKind: scopeKind(scope),
      rules,
      ruleCount,
    })
  }
}

/**
 * Split one user message into requirement-like sentences and add them to the
 * deduplicated candidate map. Only exact sentence text is retained.
 * @param candidates - mutable normalized-sentence map.
 * @param text - user message text.
 * @param time - message timestamp.
 */
function collectRequirements(candidates, text, time) {
  if (text.trim() === '') return
  if (OWN_PROMPT_PREFIXES.some(prefix => text.trim().startsWith(prefix))) return
  if (SLASH_COMMAND.test(text.trim())) return
  const withoutCode = text.replace(/```[\s\S]*?```/gu, ' ')
  for (const line of withoutCode.split(/\r?\n/u)) {
    for (const raw of line.split(/(?<=[.!?…])\s+|(?<=[。！？；])/u)) {
      let sentence = raw.trim()
      if (sentence === '') continue
      sentence = sentence.replace(/^(?:[-*+]|\d+[.)])\s+/u, '')
      if (/[?？]$/u.test(sentence)) continue
      if (sentence.length < 4) continue
      if (!REQUIREMENT_CUE.test(sentence) && !REQUIREMENT_CUE_CJK.test(sentence)) continue
      const snippet = compactText(cleanInlineMarkdown(sentence), MAX_REQUIREMENT_CHARS)
      if (snippet === '') continue
      const key = snippet.toLowerCase()
      candidates.set(key, { text: snippet, time })
    }
  }
}

/**
 * Summarize one complete Session log.
 * @param snapshot - `SessionLogSnapshot` from `sessionQuery.readSession`.
 * @returns bounded instruction, requirement, tool, and event counts.
 */
export function summarizeSessionLog(snapshot) {
  const events = Array.isArray(snapshot?.events) ? snapshot.events : []
  const files = new Map()
  const requirementCandidates = new Map()
  const toolCounts = new Map()
  const counts = {
    compactions: 0,
    toolCalls: 0,
    userMessages: 0,
    assistantMessages: 0,
    attachments: 0,
  }

  for (const event of events) {
    if (!isRecord(event)) continue
    const data = isRecord(event.data) ? event.data : {}
    if (event.type === 'user/message') {
      const source = isRecord(data.source) ? data.source : {}
      if (source.kind === 'agent-instructions') {
        applyInstructionMessage(files, data)
        continue
      }
      if (source.kind === 'user') {
        counts.userMessages += 1
        counts.attachments += attachmentCount(data.content)
        collectRequirements(requirementCandidates, textOfContent(data.content), typeof event.time === 'number' ? event.time : 0)
      }
      continue
    }
    if (event.type === 'assistant/message') {
      counts.assistantMessages += 1
      continue
    }
    if (event.type === 'tool/call') {
      counts.toolCalls += 1
      const name = typeof data.name === 'string' ? data.name.trim() : ''
      if (name !== '') toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1)
      continue
    }
    if (event.type === 'compaction/summary') {
      counts.compactions += 1
    }
  }

  let ruleBudget = MAX_TOTAL_RULES
  const instructions = []
  for (const file of files.values()) {
    if (instructions.length >= MAX_INSTRUCTION_FILES) break
    const rules = ruleBudget > 0 ? file.rules.slice(0, ruleBudget) : []
    ruleBudget -= rules.length
    instructions.push({
      path: file.path,
      scopeKind: file.scopeKind,
      rules,
      ruleCount: file.ruleCount,
      truncated: rules.length < file.ruleCount,
    })
  }

  const requirements = [...requirementCandidates.values()]
    .sort((left, right) => right.time - left.time)
    .slice(0, MAX_REQUIREMENTS)
  const tools = [...toolCounts.entries()]
    .map(([name, count]) => ({ name: compactText(name, 80), count }))
    .filter(tool => tool.name !== '')
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    .slice(0, MAX_TOOL_NAMES)

  return {
    instructions,
    instructionFileCount: files.size,
    instructionRuleCount: [...files.values()].reduce((sum, file) => sum + file.ruleCount, 0),
    requirements,
    requirementCount: requirementCandidates.size,
    tools,
    toolNameCount: toolCounts.size,
    counts,
  }
}

/**
 * Bound an optional session skill catalogue for the same view.
 * @param value - `SkillListValue` from `sessionSkillCatalog.list`.
 * @returns a count and compact skill items.
 */
export function summarizeSkillCatalog(value) {
  const skills = Array.isArray(value?.skills) ? value.skills : []
  const items = []
  for (const skill of skills) {
    if (!isRecord(skill)) continue
    const name = compactText(skill.name, 80)
    if (name === '') continue
    items.push({
      name,
      description: compactText(cleanInlineMarkdown(String(skill.description ?? '')), MAX_SKILL_DESCRIPTION_CHARS),
      modelInvocable: skill.modelInvocable === true,
    })
    if (items.length >= MAX_SKILLS) break
  }
  return { count: skills.length, items }
}

const { buildInterviewContext } = require('./interview-context');

// Only narrow a self-contained knowledge question. A technology name alone
// is insufficient: "How did your team use Redis?" needs personal evidence.
const TECH = /\b(?:redis|kafka|mysql|postgres(?:ql)?|rabbitmq|tcp|http[s]?|udp|dns|sql|java|python|javascript|react|golang|docker|kubernetes|k8s|linux)\b|数据库|索引|二叉树|哈希表|分布式|缓存|消息队列|事务隔离|垃圾回收|线程池|微服务|负载均衡|死锁|内存泄漏|幂等|一致性哈希/i;
const KNOWLEDGE = /^(?:请(?:简要|简单|简短|详细)?\s*)?(?:什么是|解释|介绍|简述|说明|比较|对比)|(?:是什么|有哪些|区别|原理|为什么|如何工作|怎么工作|如何实现|有什么用)|^(?:what (?:is|are)|how does|explain|describe|compare|why does)\b/i;
const PERSONAL = /你|我们|我在|个人|经历|项目|团队|公司|简历|实际|实战|业务|经验|岗位|职责|之前|刚才|结合|这个|那个|上述|当时|这里|它|这种|那种|前面|\b(?:you|your|yours|we|our|experience|project|team|role|resume|this|that|those|it|previous|earlier)\b/i;
const BROAD = /自我介绍|简历|离职|薪资|适合|岗位|职业|冲突|失败|分歧|挑战|多个|各个|分别|比较|对比|其他项目|刚才|之前|当时|前面|\b(?:compare|previous|earlier|conflict|challenge|salary|career|fit|resume|other projects?)\b/i;
const DETAIL = /详细|深入|系统设计|设计.{0,18}(?:系统|架构)|架构设计|分步骤|\b(?:design|in detail|deep dive)\b/i;
const SHORT = /简短|一句话|简要|多少年|几年|^(?:什么是|what (?:is|are)\b)|\b(?:briefly|one sentence)\b/i;

function singleQuestion(text) {
  return text && text.length <= 150 && !/[\n；;]|[?？。!！].+/.test(text);
}

function technical(text) {
  return singleQuestion(text) && TECH.test(text) && KNOWLEDGE.test(text) && !PERSONAL.test(text) && !/薪资|离职|年限|业绩|负责|如何看待|用过|做过|简历|那你|前者|后者|该方案|此前|其中|\b(?:career|salary|used|worked|employer)\b/i.test(text);
}

// undefined means no named project, null requires full context.
// Match only explicit project headings. Preserve the whole matching section,
// including blank lines. Unstructured or ambiguous résumés use the baseline.
function projectResume(resume, question, fast) {
  if (!singleQuestion(question) || BROAD.test(question)) return null;
  const headers = [...resume.matchAll(/^[ \t]*(?:#{1,4}[ \t]*)?(?:项目(?:名称)?[一二三四五六七八九十\d]*|project(?:[ \t]+\d+)?)[ \t]*[：:][ \t]*([^\r\n]+)/gim)];
  const matches = headers.filter(match => {
    const name = match[1].trim().toLowerCase();
    return name.length >= 3 && question.toLowerCase().includes(name);
  });
  if (!matches.length) return undefined;
  if (matches.length !== 1) return null;
  const match = matches[0];
  const next = headers[headers.indexOf(match) + 1];
  const project = resume.slice(match.index, next?.index).trim();
  if (!project.slice(match[0].length).trim()) return null;
  const intro = resume.slice(0, headers[0].index).trim();
  const selection = [fast ? intro.split('\n')[0] : intro, project].filter(Boolean).join('\n\n');
  return selection.length <= 6000 ? selection : null;
}

function selectContext(settings, question) {
  const mode = settings.contextMode;
  if (!['balanced', 'fast'].includes(mode)) return settings;
  const fast = mode === 'fast';
  const resume = (settings.resumeText || '').trim();
  const selected = projectResume(resume, question, fast);
  if (selected === undefined && technical(question)) {
    const skills = resume.split(/\r?\n/).filter(line => /^(?:技术栈|技术技能|专业技能|技能|skills|tech stack)\s*[:：]/i.test(line.trim()));
    return { ...settings, knowledgeOnly: true, resumeText: fast ? '' : skills.join('\n').slice(0, 600), jobDescription: '' };
  }
  if (!selected) return settings;
  return { ...settings, resumeText: selected, jobDescription: fast ? '' : settings.jobDescription };
}

function answerStrategy(settings, mode, text = '', rewrite) {
  const question = mode === 'answerThis' && !rewrite ? text.trim() : '';
  const selected = selectContext(settings, question);
  let length = settings.answerLength;
  if (length === 'auto') {
    length = DETAIL.test(question) ? 'detailed' : SHORT.test(question) ? 'short' : 'standard';
  }
  return { knowledgeOnly: selected !== settings && selected.knowledgeOnly === true, contextBlock: buildInterviewContext(selected), answerLength: length };
}

module.exports = { answerStrategy };

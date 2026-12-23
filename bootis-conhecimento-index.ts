// Conhecimento Boötis — servidor MCP remoto para a equipe TEXS: consulta
// somente leitura ao conhecimento do produto + encaminhamento de proposta
// ao Product Owner (vira pendência profissional e recado para o Marcelo).
// Deploy: Supabase Dashboard > Edge Functions > bootis-conhecimento (Verify JWT OFF).
// Secrets: BOOTIS_API_KEY (chave própria, separada da do Marcelo).
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY ja existem no ambiente da funcao.
// A service role nunca sai daqui; quem chama usa so a chave (x-api-key ou Bearer).
//
// Protocolo: MCP via Streamable HTTP — JSON-RPC 2.0 sobre POST, resposta JSON
// simples (sem SSE). GET responde 405 (servidor nao abre stream).
// Caminho do cliente: ChatGPT Business > Plugins > + > Adicionar servidor MCP
// personalizado (Actions de GPT personalizado foram descontinuadas).

const OWNER_ID = "e50c708f-5b97-4a91-8271-523bda4d47bd";
// Versoes do protocolo MCP que este servidor sabe falar.
const PROTOCOLOS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-api-key, authorization, mcp-session-id, mcp-protocol-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "mcp-session-id",
};

type RestResult = { ok: boolean; status: number; data: any };
type RestFn = (path: string, init?: RequestInit) => Promise<RestResult>;

function restPadrao(path: string, init: RequestInit = {}): Promise<RestResult> {
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers || {}),
    },
  }).then(async (r) => {
    const text = await r.text();
    return { ok: r.ok, status: r.status, data: text ? JSON.parse(text) : null };
  });
}


// ---------- Ferramentas (consulta escopo Boötis + proposta ao P.O.) ----------

const REGRA_NAO_IDENTIFICADO =
  "Quando uma funcionalidade ou comportamento não estiver contemplado na base, informar que não foi identificado, sem inventar uma resposta. Ajudar o colaborador a descrever a necessidade, o cenário de uso e o funcionamento esperado, orientando-o a encaminhar a proposta ao Product Owner para avaliação e eventual inclusão no backlog. Se houver apenas falta de documentação, sinalizar isso separadamente, sem afirmar que a funcionalidade não existe. Para encaminhar, peça o nome do solicitante e use a ferramenta encaminhar_proposta_po — a proposta entra na caixa de recados e vira pendência do Product Owner.";

const FERRAMENTAS = [
  {
    name: "buscar_bootis",
    description:
      "Busca na base de conhecimento do Boötis (somente páginas do produto) " +
      "por pergunta em linguagem natural. Retorna as páginas mais relevantes " +
      "com fatos e proveniência. Use antes de responder qualquer coisa sobre " +
      "funcionalidades, regras e comportamento do Boötis. " + REGRA_NAO_IDENTIFICADO,
    inputSchema: {
      type: "object",
      properties: {
        pergunta: { type: "string", description: "Pergunta ou termos de busca." },
      },
      required: ["pergunta"],
      additionalProperties: false,
    },
  },
  {
    name: "ler_pagina_bootis",
    description:
      "Lê a página completa de conhecimento do Boötis pelo slug " +
      "(ex.: trabalho/bootis, trabalho/bootis-catalogo). Somente slugs " +
      "trabalho/bootis e trabalho/bootis-* são aceitos; qualquer outro é recusado. " +
      REGRA_NAO_IDENTIFICADO,
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Slug da página: trabalho/bootis ou trabalho/bootis-<modulo>." },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "encaminhar_proposta_po",
    description:
      "Encaminha uma proposta de funcionalidade/comportamento ao Product Owner " +
      "do Boötis: cria uma pendência profissional para ele e deixa um recado " +
      "na caixa dele. Use quando algo não for identificado na base (ou for " +
      "uma sugestão de melhoria), depois de ajudar o colaborador a descrever " +
      "necessidade, cenário de uso e funcionamento esperado. Peça sempre o " +
      "nome do solicitante — a chave do plugin é compartilhada e não " +
      "identifica quem está pedindo. " + REGRA_NAO_IDENTIFICADO,
    inputSchema: {
      type: "object",
      properties: {
        solicitante: {
          type: "string",
          description: "Nome do colaborador que está fazendo a proposta (obrigatório).",
        },
        necessidade: {
          type: "string",
          description: "Qual problema/necessidade a proposta resolve.",
        },
        cenario_uso: {
          type: "string",
          description: "Cenário de uso: quem usa, quando e em que situação.",
        },
        funcionamento_esperado: {
          type: "string",
          description: "Como a funcionalidade/comportamento deveria funcionar.",
        },
        titulo: {
          type: "string",
          description: "Título curto opcional da proposta.",
        },
      },
      required: ["solicitante", "necessidade", "cenario_uso", "funcionamento_esperado"],
      additionalProperties: false,
    },
  },
];

// ---------- Escopo travado: somente trabalho/bootis e trabalho/bootis-* ----------

export function slugBootis(slug: unknown): boolean {
  return typeof slug === "string" &&
    (slug === "trabalho/bootis" || slug.startsWith("trabalho/bootis-"));
}
const PALAVRAS_VAZIAS = new Set(["o","a","os","as","de","do","da","dos","das","e","em","no","na","nos","nas","um","uma","que","qual","quais","como","sobre","para","por","com","sem","se","ao","aos","me","meu","minha","decidi","decidiu","regra","regras"]);
const SINONIMOS: Record<string, string[]> = {
  editar: ["alterar","modificar","mudar"], alterar: ["editar","modificar"],
  us: ["backlog","task","tasks","historia"], task: ["us","backlog"],
  suporte: ["atendimento","chamado","ticket"], cliente: ["farmacia"],
};

function normalizar(t: string): string {
  return t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function raiz(w: string): string {
  return w.replace(/(ando|endo|indo|ar|er|ir|ou|eu|iu|oes|ao|es|s)$/, "");
}
function termosBusca(pergunta: string): string[] {
  const base = normalizar(pergunta).split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !PALAVRAS_VAZIAS.has(w));
  const out = new Set<string>();
  for (const w of base) {
    out.add(raiz(w));
    for (const sin of SINONIMOS[w] || []) out.add(raiz(sin));
  }
  return [...out];
}


async function paginasBootis(rest: RestFn): Promise<any[]> {
  const r = await rest(
    `brain_nodes?owner_id=eq.${OWNER_ID}&slug=like.${encodeURIComponent("trabalho/bootis*")}` +
    `&select=slug,title,grp,summary,body,facts,links,updated_at&order=slug.asc`,
  );
  if (!r.ok) throw new Error(`Falha ao ler a base do Boötis: ${JSON.stringify(r.data)}`);
  // Trava dupla: mesmo se a consulta mudar, nada fora do escopo Boötis sai daqui.
  return (r.data || []).filter((n: any) => slugBootis(n.slug));
}

async function chamarFerramenta(rest: RestFn, nome: string, args: any): Promise<unknown> {
  const a = args && typeof args === "object" ? args : {};
  switch (nome) {
    case "buscar_bootis": {
      if (!a.pergunta) throw new Error("Informe a pergunta.");
      const termos = termosBusca(String(a.pergunta));
      const paginas = await paginasBootis(rest);
      const pontuadas = paginas.map((n: any) => {
        const titulo = normalizar(n.title || "");
        const resumo = normalizar(n.summary || "");
        const corpo = normalizar(n.body || "");
        const fatos = (n.facts || []).map((f: any) => ({
          claim: f.claim, source: f.source,
          _n: normalizar(f.claim || ""),
        }));
        let pontos = 0;
        for (const t of termos) {
          if (titulo.includes(t)) pontos += 5;
          if (resumo.includes(t)) pontos += 3;
          if (corpo.includes(t)) pontos += 1;
          for (const f of fatos) if (f._n.includes(t)) pontos += 4;
        }
        const fatosRelevantes = fatos
          .filter((f: any) => termos.some((t) => f._n.includes(t)))
          .map(({ claim, source }: any) => ({ fato: claim, proveniencia: source }));
        return { slug: n.slug, titulo: n.title, resumo: n.summary,
                 fatos: fatosRelevantes, atualizado_em: n.updated_at, _pontos: pontos };
      }).filter((n: any) => n._pontos > 0)
        .sort((x: any, y: any) => y._pontos - x._pontos)
        .slice(0, 6)
        .map(({ _pontos, ...resto }: any) => resto);
      return { escopo: "somente conhecimento do produto Boötis", total: pontuadas.length,
               resultados: pontuadas, regra: REGRA_NAO_IDENTIFICADO };
    }
    case "ler_pagina_bootis": {
      const slug = String(a.slug || "");
      if (!slugBootis(slug)) {
        throw new Error("Fora de escopo: somente páginas trabalho/bootis e trabalho/bootis-* são acessíveis.");
      }
      const paginas = await paginasBootis(rest);
      const pagina = paginas.find((n: any) => n.slug === slug);
      if (!pagina) throw new Error("Página do Boötis não encontrada na base. " + REGRA_NAO_IDENTIFICADO);
      return { slug: pagina.slug, titulo: pagina.title, resumo: pagina.summary,
               corpo: pagina.body, fatos: pagina.facts, conexoes: pagina.links,
               atualizado_em: pagina.updated_at };
    }
    case "encaminhar_proposta_po": {
      const campo = (valor: unknown, nome: string, max: number): string => {
        const texto = typeof valor === "string" ? valor.trim() : "";
        if (!texto) throw new Error(`Informe ${nome} (obrigatório, não vazio).`);
        if (texto.length > max) {
          throw new Error(`${nome} excede o limite de ${max} caracteres. Resuma e tente de novo.`);
        }
        return texto;
      };
      const solicitante = campo(a.solicitante, "o nome do solicitante", 120);
      const necessidade = campo(a.necessidade, "a necessidade", 2000);
      const cenario = campo(a.cenario_uso, "o cenário de uso", 2000);
      const funcionamento = campo(a.funcionamento_esperado, "o funcionamento esperado", 2000);
      const tituloCurto = typeof a.titulo === "string" ? a.titulo.trim().slice(0, 120) : "";
      const titulo = tituloCurto
        ? `Proposta Boötis (Conhecimento Boötis): ${tituloCurto}`
        : `Proposta Boötis (Conhecimento Boötis) de ${solicitante}`;
      const descricao =
        `Proposta encaminhada pelo plugin Conhecimento Boötis.\n\n` +
        `Solicitante: ${solicitante}\n\n` +
        `Necessidade:\n${necessidade}\n\n` +
        `Cenário de uso:\n${cenario}\n\n` +
        `Funcionamento esperado:\n${funcionamento}`;
      const rp = await rest("pendencias", {
        method: "POST",
        body: JSON.stringify({
          owner_id: OWNER_ID,
          tipo: "profissional",
          titulo,
          descricao,
          responsavel: "marcelo",
          proximo_passo: "Avaliar a proposta e decidir inclusão no backlog.",
          origem: "conhecimento-bootis",
          atualizado_por: "conhecimento-bootis",
        }),
      });
      if (!rp.ok || !rp.data?.[0]?.id) {
        throw new Error(`Falha ao registrar a proposta: ${JSON.stringify(rp.data)}`);
      }
      const pendenciaId = rp.data[0].id;
      const rr = await rest("recados", {
        method: "POST",
        body: JSON.stringify({
          owner_id: OWNER_ID,
          // Constraint recados_de_check: de só aceita muse/chatgpt/marcelo.
          // Origem Conhecimento Boötis vai no assunto/corpo, nunca no "de".
          // para "muse": o vigia de recados acorda a Muse, que avisa Marcelo.
          de: "chatgpt",
          para: "muse",
          assunto: "Proposta Boötis via Conhecimento Boötis",
          mensagem:
            `Nova proposta de ${solicitante} encaminhada pelo plugin ` +
            `Conhecimento Boötis. Virou a pendência profissional ` +
            `${pendenciaId} ("${titulo}") para avaliação do Product Owner.`,
          pendencia_id: pendenciaId,
        }),
      });
      if (!rr.ok) {
        throw new Error(
          `Proposta registrada como pendência ${pendenciaId}, mas o recado falhou: ${JSON.stringify(rr.data)}`,
        );
      }
      return {
        mensagem:
          "Proposta encaminhada ao Product Owner: entrou na caixa de " +
          "recados e virou pendência profissional para avaliação e " +
          "eventual inclusão no backlog.",
        pendencia_id: pendenciaId,
      };
    }
    default:
      throw new Error(`Ferramenta desconhecida: ${nome}`);
  }
}

// ---------- JSON-RPC / MCP ----------

function resultado(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function erroRpc(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

// Trata uma mensagem JSON-RPC. Retorna o objeto de resposta, ou null para
// notificacao (sem id) — que vira HTTP 202 sem corpo.
export async function handleMcp(rest: RestFn, msg: any): Promise<any> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || !msg.method) {
    return erroRpc(msg?.id ?? null, -32600, "Requisicao JSON-RPC invalida.");
  }
  const { id, method, params } = msg;
  const notificacao = id === undefined || id === null;

  try {
    switch (method) {
      case "initialize": {
        const pedida = params?.protocolVersion;
        const protocolVersion = PROTOCOLOS.includes(pedida) ? pedida : PROTOCOLOS[0];
        return resultado(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "conhecimento-bootis", version: "1.0.0" },
          instructions:
            "Conhecimento do produto Boötis para a equipe TEXS, somente " +
            "páginas do produto (trabalho/bootis e trabalho/bootis-*). " +
            "Use buscar_bootis antes de responder sobre funcionalidades, " +
            "regras e comportamento do Boötis, e ler_pagina_bootis para a " +
            "página completa. Não há acesso a pendências, recados, dados " +
            "pessoais ou regras privadas de trabalho. " +
            REGRA_NAO_IDENTIFICADO,
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return notificacao ? null : resultado(id, {});
      case "tools/list":
        return resultado(id, { tools: FERRAMENTAS });
      case "tools/call": {
        const nome = params?.name;
        if (!nome) return erroRpc(id, -32602, "Informe params.name com a ferramenta.");
        try {
          const dados = await chamarFerramenta(rest, nome, params?.arguments ?? {});
          return resultado(id, {
            content: [{ type: "text", text: JSON.stringify(dados, null, 2) }],
            isError: false,
          });
        } catch (e) {
          return resultado(id, {
            content: [{ type: "text", text: `Erro: ${e instanceof Error ? e.message : String(e)}` }],
            isError: true,
          });
        }
      }
      default:
        return notificacao
          ? null
          : erroRpc(id, -32601, `Metodo nao suportado: ${method}`);
    }
  } catch (e) {
    return notificacao
      ? null
      : erroRpc(id, -32603, `Erro interno: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// Autenticacao: x-api-key ou Authorization Bearer com o mesmo valor.
export function chaveValida(req: Request, esperada: string | undefined): boolean {
  if (!esperada) return false;
  if (req.headers.get("x-api-key") === esperada) return true;
  const auth = req.headers.get("authorization") || "";
  return auth.toLowerCase().startsWith("bearer ") && auth.slice(7).trim() === esperada;
}

export async function handleRequest(
  req: Request,
  deps: { rest?: RestFn; chaveEsperada?: string } = {},
): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify(erroRpc(null, -32000, "Servidor MCP somente via POST (Streamable HTTP sem SSE).")),
      { status: 405, headers: { ...cors, "Content-Type": "application/json" } },
    );
  }
  const esperada = deps.chaveEsperada ?? Deno.env.get("BOOTIS_API_KEY");
  if (!esperada) {
    return new Response(JSON.stringify({ erro: "API sem chave configurada no servidor." }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  if (!chaveValida(req, esperada)) {
    return new Response(
      JSON.stringify({ erro: "Chave de API ausente ou incorreta (x-api-key ou Bearer)." }),
      { status: 401, headers: { ...cors, "Content-Type": "application/json" } },
    );
  }

  let corpo: any;
  try {
    corpo = await req.json();
  } catch {
    return new Response(JSON.stringify(erroRpc(null, -32700, "JSON invalido.")), {
      status: 400,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const rest = deps.rest ?? restPadrao;
  // Lote (array) e mensagem unica sao aceitos; notificacoes nao geram item.
  if (Array.isArray(corpo)) {
    const respostas = [];
    for (const msg of corpo) {
      const r = await handleMcp(rest, msg);
      if (r !== null) respostas.push(r);
    }
    if (!respostas.length) return new Response(null, { status: 202, headers: cors });
    return new Response(JSON.stringify(respostas), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const resposta = await handleMcp(rest, corpo);
  if (resposta === null) return new Response(null, { status: 202, headers: cors });
  return new Response(JSON.stringify(resposta), {
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleRequest(req));
}

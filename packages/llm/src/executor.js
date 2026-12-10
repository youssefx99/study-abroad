import { createService, finaliseService, listen, route } from '@flow/service-kit';
import { ok, AppError, getErrorMessage, renderTemplate, extractVariables, resolveModelConfig } from '@flow/shared';
import { searchWeb, extractPages, renderSearchResults, renderPageEvidence } from '@flow/search';
import { runPrompt, describeEngineModel } from './index.js';
import { resolveEngineSelection } from './secrets.js';

/**
 * Builds a stage service.
 *
 * Research, analysis, and outreach are separate deployables with separate
 * scaling characteristics — research is slow and web-bound, outreach is fast
 * and token-heavy — but they execute prompts identically. This factory holds
 * the shared behaviour so the three service files stay declarative.
 *
 * @param {{
 *   name: 'research' | 'analysis' | 'outreach',
 *   port: number | string,
 *   defaultModel: string,
 *   description: string
 * }} definition
 */
export function createExecutorService({ name, port, defaultModel, description }) {
  const { app, logger } = createService({ name });

  app.get('/describe', (_req, res) => {
    res.json(ok({ service: name, description, defaultModel }));
  });

  /**
   * Executes one pipeline step for one target.
   *
   * The whole request is self-contained: the orchestrator sends the prompt
   * text, the config, and the context. Nothing here reads the database, which
   * is what lets these three services scale independently of the rest.
   */
  app.post(
    '/execute',
    route(async (req, res) => {
      const started = Date.now();
      const { step, context = {}, runtime = {} } = req.body ?? {};

      if (!step || typeof step !== 'object') {
        throw new AppError('The request is missing the step definition.', 422);
      }
      if (!step.userPrompt || !String(step.userPrompt).trim()) {
        throw new AppError(`Step "${step.title ?? step.key}" has an empty prompt. Open it in the Prompt studio and add one.`, 422);
      }

      // Decided from code, not from the request: a stored prompt from an older
      // workspace must not be able to send a rejected parameter, and the model
      // must be the one chosen under Settings rather than a hardcoded default.
      const selection = await resolveEngineSelection();
      const config = { ...resolveModelConfig(step.config), model: selection.model };

      const system = renderTemplate(step.systemPrompt ?? '', context);
      const user = renderTemplate(step.userPrompt, context);
      const missingVariables = [...new Set([...system.missing, ...user.missing])];

      // The selected provider is the one that answers, so its credential is the
      // one that matters. A provider with no key is a demo, not a run that
      // fails forty targets in.
      const demoMode = Boolean(runtime.demoMode) || !selection.hasCredential;

      // The engine label, not the step's stored OpenAI id: under a dev engine
      // that id never runs, and a log claiming otherwise sends people looking
      // in the wrong place.
      const engineLabel = demoMode ? 'demo' : describeEngineModel(config.model, selection.provider);
      logger.info(
        `${step.key} -> ${engineLabel}${config.webSearch ? ' +web' : ''}` +
          `${missingVariables.length ? ` [${missingVariables.length} empty variables]` : ''}`,
      );

      // Search is done by Flow, not by the model: the dev engines (OpenCode's
      // one-shot endpoint, and the free Chat Completions providers) cannot run
      // provider tools, so live evidence goes into the prompt. The OpenAI path
      // keeps its native web search, and demo output never searches.
      //
      // The target's own links are read first: a search for the name can miss
      // the faculty page or return only a snippet, and a research step that
      // never saw the page will correctly refuse to verify the target. A
      // search then runs for recent work the links do not cover.
      let liveEvidence = false;
      if (config.webSearch && selection.provider !== 'openai' && !demoMode) {
        const target = context?.target ?? {};
        const links = Array.isArray(target.links)
          ? target.links.map((link) => (typeof link === 'string' ? link : link?.url)).filter(Boolean)
          : [];
        const searchQuery = [target.name, target.organization].filter(Boolean).join(' ').trim();

        if (links.length) {
          try {
            const pages = await extractPages(links, { maxPages: 3 });
            if (pages.length) {
              user.text += renderPageEvidence(pages);
              liveEvidence = true;
              logger.info(`${step.key} +pages: read ${pages.length} of ${links.length} target link${links.length === 1 ? '' : 's'}`);
            } else {
              logger.warn(`${step.key} could not read any of the target's links; relying on search only.`);
            }
          } catch (error) {
            logger.warn(`${step.key} link extraction failed (${getErrorMessage(error)}); continuing.`);
          }
        }

        if (searchQuery) {
          try {
            const results = await searchWeb(searchQuery, { maxResults: 5 });
            user.text += renderSearchResults(searchQuery, results);
            liveEvidence = true;
            logger.info(`${step.key} +search: "${searchQuery}" -> ${results.length} results`);
          } catch (error) {
            logger.warn(`${step.key} web search failed (${getErrorMessage(error)}); continuing without search.`);
          }
        } else if (!links.length) {
          logger.warn(`${step.key} asked for web search, but had no target name or links to work from; continuing without.`);
        }
      }

      const result = await runPrompt({
        systemPrompt: system.text,
        userPrompt: user.text,
        // The executor satisfied the search requirement itself, so the model
        // call must not log a misleading "ran without search" warning.
        config: liveEvidence ? { ...config, webSearch: false } : config,
        outputSchema: step.outputSchema ?? null,
        schemaName: String(step.key ?? name).replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 60) || 'structured_output',
        apiKey: selection.apiKey,
        provider: selection.provider,
        model: selection.model,
        baseUrl: selection.baseUrl,
        demoMode,
        demoSeed: `${context?.target?.id ?? ''}:${step.key ?? ''}`,
        // Explicit hints beat parsing them back out of the rendered prompt,
        // where the applicant block and the target block both contain "Name:".
        demoHints: {
          targetName: context?.target?.name ?? '',
          organization: context?.target?.organization ?? '',
          applicantName: context?.applicant?.fullName ?? context?.applicant?.name ?? '',
          focus: context?.target?.focusAreas || context?.applicant?.researchInterests || '',
        },
        logger,
      });

      res.json(
        ok({
          stepKey: step.key,
          output: result.output,
          rawText: result.text,
          usage: result.usage,
          engine: result.engine,
          missingVariables,
          detectedVariables: extractVariables(step.systemPrompt, step.userPrompt),
          renderedPrompt: {
            system: system.text,
            user: user.text,
            approximateTokens: Math.round((system.text.length + user.text.length) / 4),
          },
          durationMs: Date.now() - started,
        }),
      );
    }),
  );

  finaliseService(app, logger);
  listen(app, port, logger);

  return app;
}

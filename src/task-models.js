// Overrides stay on the selected provider and inherit its endpoint and credentials.
const TASK_MODELS = {
  translation: 'translationModels',
  englishAnswer: 'englishModels',
  mockInterview: 'mockModels'
};

function taskSettings(settings, task) {
  const provider = settings.provider;
  const model = settings[TASK_MODELS[task]]?.[provider]?.trim();
  if (!model) return settings;
  return { ...settings, models: { ...settings.models, [provider]: model } };
}

function routeOutputs(settings, createLLM) {
  const fallback = createLLM(settings);
  return {
    ready: fallback.ready,
    configurationError: fallback.configurationError,
    stream(request) {
      const selected = taskSettings(settings, request.output);
      return (selected === settings ? fallback : createLLM(selected)).stream(request);
    }
  };
}

module.exports = { taskSettings, routeOutputs };

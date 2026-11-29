import type {
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
  SchemaObject,
} from '@nestjs/swagger';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

// Sample values for path parameters in example error paths.
const GHANAWORKS_USER_ID = '5001';
const OBJECT_ID = '665f1c2ab9e4d3a1c8f0b123';

interface ErrorExample {
  error?: {
    path?: string;
    details?: { field: string; message: string }[];
  };
}

/**
 * Error examples come from one shared decorator, which can't know the route
 * it decorates. This rewrites each example after the document is built:
 * `error.path` becomes that endpoint's path, and 400 examples name one of
 * its own inputs (or drop `details` when it has none).
 */
export function personalizeErrorExamples(document: OpenAPIObject): void {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const examplePath = samplePath(path);
      const field = firstInput(operation, document);

      for (const [status, shared] of Object.entries(
        operation.responses ?? {},
      )) {
        if (!shared || '$ref' in shared) continue;
        // A controller-level decorator (e.g. 429 on every auth route) puts
        // one response object on all of that controller's operations, so
        // edit a copy owned by this operation only.
        const response = structuredClone(shared);
        operation.responses[status] = response;
        for (const media of Object.values(response.content ?? {})) {
          const example = media.example as ErrorExample | undefined;
          if (!example?.error) continue;
          const error = { ...example.error, path: examplePath };
          if (status === '400') {
            if (field) {
              error.details = [
                { field, message: `${field} has an invalid value` },
              ];
            } else {
              delete error.details;
            }
          }
          media.example = { ...example, error };
        }
      }
    }
  }
}

/** `/api/v1/posts/{postId}` -> `/api/v1/posts/665f...` */
function samplePath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    name === 'userId' ? GHANAWORKS_USER_ID : OBJECT_ID,
  );
}

/** First query/path parameter, else the first body property. */
function firstInput(
  operation: OperationObject,
  document: OpenAPIObject,
): string | undefined {
  const parameter = (operation.parameters ?? []).find(
    (p): p is ParameterObject =>
      !('$ref' in p) && (p.in === 'query' || p.in === 'path'),
  );
  if (parameter) {
    return parameter.name;
  }

  const body = operation.requestBody;
  if (!body || '$ref' in body) {
    return undefined;
  }
  for (const media of Object.values(body.content ?? {})) {
    const schema = resolve(media.schema, document);
    const properties = Object.keys(schema?.properties ?? {});
    const name = schema?.required?.[0] ?? properties[0];
    if (name) {
      return name;
    }
  }
  return undefined;
}

function resolve(
  schema: SchemaObject | ReferenceObject | undefined,
  document: OpenAPIObject,
): SchemaObject | undefined {
  if (!schema || !('$ref' in schema)) {
    return schema;
  }
  const name = schema.$ref.split('/').pop()!;
  const target = document.components?.schemas?.[name];
  return target && !('$ref' in target) ? target : undefined;
}

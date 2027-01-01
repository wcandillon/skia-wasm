/*
 * The functions the TypeScript side calls. Plain C exports: numbers and
 * pointers in, numbers and pointers out, no wrapper objects.
 */
#include <cstdint>
#include <string>

#include <emscripten/emscripten.h>
#include <webgpu/webgpu_cpp.h>

#include "include/core/SkColorSpace.h"
#include "include/core/SkData.h"
#include "include/core/SkPixmap.h"
#include "include/gpu/graphite/BackendTexture.h"
#include "include/gpu/graphite/Image.h"
#include "include/gpu/graphite/dawn/DawnGraphiteTypes.h"

#include "immediate.h"

using skwasm::Context;

namespace {

std::string gDescription;

const char* uniformType(SkRuntimeEffect::Uniform::Type type) {
  using Type = SkRuntimeEffect::Uniform::Type;
  switch (type) {
    case Type::kFloat:
      return "float";
    case Type::kFloat2:
      return "float2";
    case Type::kFloat3:
      return "float3";
    case Type::kFloat4:
      return "float4";
    case Type::kFloat2x2:
      return "float2x2";
    case Type::kFloat3x3:
      return "float3x3";
    case Type::kFloat4x4:
      return "float4x4";
    case Type::kInt:
      return "int";
    case Type::kInt2:
      return "int2";
    case Type::kInt3:
      return "int3";
    case Type::kInt4:
      return "int4";
  }
  return "unknown";
}

uint32_t addImage(sk_sp<SkImage> image, wgpu::Texture texture = nullptr) {
  if (!image) {
    skwasm::setError("Skia did not create the image.");
    return 0;
  }
  return Context::Get()->store().add(
      sk_make_sp<skwasm::ImageResource>(std::move(image), std::move(texture)));
}

}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE int sk_init(WGPUDevice device) {
  return Context::Init(device) ? 1 : 0;
}

// Draws on the CPU: no device.
EMSCRIPTEN_KEEPALIVE int sk_init_cpu() { return Context::InitCPU() ? 1 : 0; }

EMSCRIPTEN_KEEPALIVE const char* sk_last_error() {
  return skwasm::lastError();
}

// ---- Context resources. A handle is one reference, given up by
// sk_resource_release(). Zero is a failure: see sk_last_error().

EMSCRIPTEN_KEEPALIVE uint32_t sk_effect_create(const char* sksl) {
  sk_sp<skwasm::EffectResource> effect = Context::Get()->effect(sksl);
  return effect ? Context::Get()->store().add(std::move(effect)) : 0;
}

// The uniforms and the children of an effect as JSON, valid until the next
// call.
EMSCRIPTEN_KEEPALIVE const char* sk_effect_describe(uint32_t handle) {
  skwasm::Resource* resource = Context::Get()->store().get(handle);
  if (!resource || resource->type() != skwasm::Resource::Type::kEffect) {
    return nullptr;
  }
  const SkRuntimeEffect* effect =
      static_cast<skwasm::EffectResource*>(resource)->effect();
  gDescription = "{\"size\":" + std::to_string(effect->uniformSize()) +
                 ",\"uniforms\":[";
  bool first = true;
  for (const SkRuntimeEffect::Uniform& uniform : effect->uniforms()) {
    gDescription += first ? "" : ",";
    first = false;
    gDescription += "{\"name\":\"" + std::string(uniform.name) +
                    "\",\"type\":\"" + uniformType(uniform.type) +
                    "\",\"offset\":" + std::to_string(uniform.offset) +
                    ",\"count\":" + std::to_string(uniform.count) +
                    ",\"size\":" + std::to_string(uniform.sizeInBytes()) + "}";
  }
  gDescription += "],\"children\":[";
  first = true;
  for (const SkRuntimeEffect::Child& child : effect->children()) {
    gDescription += first ? "" : ",";
    first = false;
    gDescription += "\"" + std::string(child.name) + "\"";
  }
  gDescription += "]}";
  return gDescription.c_str();
}

// Decodes an encoded image, and uploads it for Graphite.
EMSCRIPTEN_KEEPALIVE uint32_t sk_image_decode(const uint8_t* bytes,
                                              size_t length) {
  sk_sp<SkImage> decoded =
      SkImages::DeferredFromEncodedData(SkData::MakeWithCopy(bytes, length));
  if (!decoded) {
    skwasm::setError("The image could not be decoded.");
    return 0;
  }
  return addImage(Context::Get()->makeDrawable(decoded));
}

// An image of RGBA pixels, row by row, which are copied. `alpha`: 0
// unpremultiplied, 1 premultiplied, 2 opaque, which overwrites the alpha of
// `pixels`: Skia would read it otherwise.
EMSCRIPTEN_KEEPALIVE uint32_t sk_image_from_pixels(uint8_t* pixels,
                                                   int width,
                                                   int height,
                                                   int alpha) {
  const SkAlphaType alphaType = alpha == 2   ? kOpaque_SkAlphaType
                                : alpha == 1 ? kPremul_SkAlphaType
                                             : kUnpremul_SkAlphaType;
  if (alphaType == kOpaque_SkAlphaType) {
    const size_t size = static_cast<size_t>(width) * height * 4;
    for (size_t i = 3; i < size; i += 4) {
      pixels[i] = 255;
    }
  }
  const SkPixmap pixmap(
      SkImageInfo::Make(width, height, kRGBA_8888_SkColorType, alphaType,
                        SkColorSpace::MakeSRGB()),
      pixels, static_cast<size_t>(width) * 4);
  return addImage(
      Context::Get()->makeDrawable(SkImages::RasterFromPixmapCopy(pixmap)));
}

// Another image of the same pixels, with mipmaps.
EMSCRIPTEN_KEEPALIVE uint32_t sk_image_with_mipmaps(uint32_t handle) {
  sk_sp<SkImage> image = skwasm::imageOf(handle);
  if (!image) {
    skwasm::setError("The image was released.");
    return 0;
  }
  return addImage(Context::Get()->withMipmaps(image));
}

// `texture` comes from WebGPU.importJsTexture(); its reference is taken over.
EMSCRIPTEN_KEEPALIVE uint32_t sk_image_from_texture(WGPUTexture cTexture,
                                                    int opaque) {
  wgpu::Texture texture = wgpu::Texture::Acquire(cTexture);
  if (!Context::Get()->recorder()) {
    skwasm::setError("Skia draws on the CPU: it has no textures.");
    return 0;
  }
  return addImage(
      SkImages::WrapTexture(
          Context::Get()->recorder(),
          skgpu::graphite::BackendTextures::MakeDawn(texture.Get()),
          opaque ? kOpaque_SkAlphaType : kPremul_SkAlphaType,
          SkColorSpace::MakeSRGB()),
      texture);
}

EMSCRIPTEN_KEEPALIVE void sk_resource_release(uint32_t handle) {
  Context::Get()->store().release(handle);
}

EMSCRIPTEN_KEEPALIVE int sk_tick() { return Context::Get()->tick() ? 1 : 0; }

}  // extern "C"

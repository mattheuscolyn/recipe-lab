import { useEffect, useState } from 'react'
import { downloadRecipePhoto, readRecipePhoto } from '../cloud/recipePhotos'

export function RecipeThumbnail({ recipeId, showAttribution = false }: { recipeId: string; showAttribution?: boolean }) {
  const photo = readRecipePhoto(recipeId)
  const path = photo?.path
  const [image, setImage] = useState<{ path: string; url: string } | null>(null)
  useEffect(() => {
    if (!path) return
    let active = true
    let url: string | undefined
    void downloadRecipePhoto(path).then((blob) => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setImage({ path, url })
    }).catch(() => { /* Show the placeholder if the private image cannot load. */ })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [path])
  const visibleImage = image?.path === path ? image : null
  return <span className="recipe-photo">
    {visibleImage ? <img className="recipe-thumbnail" src={visibleImage.url} alt="" loading="lazy" /> :
      <span className="recipe-thumbnail recipe-photo-placeholder" aria-hidden="true">🍽️</span>}
    {showAttribution && visibleImage && photo?.attribution ? <small>{photo.attribution}</small> : null}
  </span>
}
